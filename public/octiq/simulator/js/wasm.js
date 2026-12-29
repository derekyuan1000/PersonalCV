// Generic wasm loading: fetch + compile if the file exists, build an import object from the module's
// declared imports (env functions we provide, a small WASI shim, stubs for anything else).

export async function fetchModule(url) {
  try {
    const r = await fetch(url, { cache: 'no-cache' });
    if (!r.ok) return null;
    const buf = await r.arrayBuffer();
    const u8 = new Uint8Array(buf, 0, 4);
    if (buf.byteLength < 8 || u8[0] !== 0 || u8[1] !== 0x61 || u8[2] !== 0x73 || u8[3] !== 0x6d) return null; // "\0asm"
    return await WebAssembly.compile(buf);
  } catch (e) {
    console.warn('wasm load failed', url, e);
    return null;
  }
}

export class WasiExit extends Error { constructor(code) { super(`proc_exit(${code})`); this.code = code; } }

// mem() must return the current WebAssembly.Memory (look up lazily: growth replaces .buffer)
function wasiShim(mem, log, onExit) {
  const dv = () => new DataView(mem().buffer);
  const u8 = () => new Uint8Array(mem().buffer);
  const lineBuf = { 1: '', 2: '' };
  const dec = new TextDecoder();
  return {
    fd_write(fd, iovs, n, nwritten) {
      let total = 0; const d = dv();
      for (let i = 0; i < n; i++) {
        const p = d.getUint32(iovs + i * 8, true), l = d.getUint32(iovs + i * 8 + 4, true);
        lineBuf[fd] = (lineBuf[fd] || '') + dec.decode(u8().slice(p, p + l));
        total += l;
      }
      let s = lineBuf[fd], k;
      while ((k = s.indexOf('\n')) >= 0) { log((fd === 2 ? '[stderr] ' : '') + s.slice(0, k)); s = s.slice(k + 1); }
      lineBuf[fd] = s;
      dv().setUint32(nwritten, total, true);
      return 0;
    },
    fd_read(fd, iovs, n, nread) { dv().setUint32(nread, 0, true); return 0; },
    fd_close() { return 0; },
    fd_seek(fd, lo, whence, out) { return 70; },           // ESPIPE
    fd_fdstat_get(fd, out) { if (fd > 2) return 8; const d = dv(); d.setUint8(out, 2); d.setUint16(out + 2, 0, true); d.setBigUint64(out + 8, 0n, true); d.setBigUint64(out + 16, 0n, true); return 0; },
    fd_fdstat_set_flags() { return 0; },
    fd_prestat_get() { return 8; },                         // EBADF: no preopened dirs
    fd_prestat_dir_name() { return 8; },
    path_open() { return 44; },                             // ENOENT
    clock_time_get(id, prec, out) {
      const ns = id === 0 ? BigInt(Date.now()) * 1000000n : BigInt(Math.round(performance.now() * 1e6));
      dv().setBigUint64(out, ns, true); return 0;
    },
    clock_res_get(id, out) { dv().setBigUint64(out, 1000n, true); return 0; },
    random_get(p, l) { crypto.getRandomValues(u8().subarray(p, p + l)); return 0; },
    environ_sizes_get(c, s) { dv().setUint32(c, 0, true); dv().setUint32(s, 0, true); return 0; },
    environ_get() { return 0; },
    args_sizes_get(c, s) { dv().setUint32(c, 0, true); dv().setUint32(s, 0, true); return 0; },
    args_get() { return 0; },
    sched_yield() { return 0; },
    poll_oneoff(i, o, n, ne) { dv().setUint32(ne, 0, true); return 0; },
    proc_exit(code) { onExit(code); throw new WasiExit(code); },
  };
}

// env: object of JS functions for module "env". Returns { instance, exports, memory() }.
export async function instantiate(module, env, { log = console.log, onExit = () => {}, tag = 'wasm' } = {}) {
  let importedMemory = null, instance = null;
  const mem = () => (instance && instance.exports.memory) || importedMemory;
  const wasi = wasiShim(mem, log, onExit);
  // common Emscripten "env" imports (used when a module is built without its JS glue)
  const dec = new TextDecoder();
  const cstr = (p) => { const u = new Uint8Array(mem().buffer); let e = p; while (u[e]) e++; return dec.decode(u.subarray(p, e)); };
  const emEnv = {
    emscripten_resize_heap(req) {
      const m = mem(), cur = m.buffer.byteLength;
      try { m.grow(Math.ceil((Math.max(req >>> 0, cur * 1.25) - cur) / 65536)); return 1; } catch { return 0; }
    },
    emscripten_memcpy_big(d, s, n) { new Uint8Array(mem().buffer).copyWithin(d, s, s + n); },
    _emscripten_memcpy_js(d, s, n) { new Uint8Array(mem().buffer).copyWithin(d, s, s + n); },
    emscripten_get_now: () => performance.now(),
    emscripten_date_now: () => Date.now(),
    _emscripten_get_now_is_monotonic: () => 1,
    emscripten_get_heap_max: () => 1 << 30,
    abort() { throw new Error(`${tag}: abort()`); },
    _abort_js() { throw new Error(`${tag}: abort()`); },
    __assert_fail(c, f, l, fn) { throw new Error(`${tag}: assert ${cstr(c)} at ${cstr(f)}:${l} ${cstr(fn)}`); },
  };
  const imports = {};
  const warned = new Set();
  for (const imp of WebAssembly.Module.imports(module)) {
    const ns = (imports[imp.module] ||= {});
    if (imp.kind === 'memory') {
      importedMemory ||= new WebAssembly.Memory({ initial: 256, maximum: 16384 });
      ns[imp.name] = importedMemory;
    } else if (imp.kind === 'function') {
      const fn = imp.module === 'env' ? env[imp.name] || emEnv[imp.name] : imp.module.startsWith('wasi') ? wasi[imp.name] : undefined;
      ns[imp.name] = fn || ((...a) => {
        const k = imp.module + '.' + imp.name;
        if (!warned.has(k)) { warned.add(k); log(`[${tag}] unimplemented import ${k} (stub returns 0)`); }
        return imp.module.startsWith('wasi') ? 52 : 0;   // ENOSYS for WASI
      });
    } else {
      throw new Error(`${tag}: cannot satisfy ${imp.kind} import ${imp.module}.${imp.name}`);
    }
  }
  instance = await WebAssembly.instantiate(module, imports);
  const ex = instance.exports;
  if (ex._initialize) ex._initialize();                    // WASI reactor / emscripten standalone
  else if (ex.__wasm_call_ctors) ex.__wasm_call_ctors();
  return { instance, exports: ex, memory: mem };
}
