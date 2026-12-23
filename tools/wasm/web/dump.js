/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Minimal headless adapter for the prebuilt WASM kernel (ABI v1, see ABI.md).
 * check_three_way.py loads /dump.html?sample=<id> in headless Chrome and waits
 * for #status == "ready", then calls frame/runtimeDump/width/height/buffer on
 * window.JsonUiKernel. It never uses the interactive editor shell.
 */

const DUMP_SAMPLES = {
  hello: {
    doc: "samples/hello/root.json",
    sidecar: "samples/hello/root.aot.json",
    env: "width=320,height=480,density=1.0,font_scale=1.0,language=en,theme=default",
  },
  free_layout: {
    doc: "samples/free_layout/root.json",
    env: "width=320,height=480,density=1.0,font_scale=1.0,language=en,theme=default",
  },
  form: {
    doc: "samples/form/root.json",
    env: "width=320,height=480,density=1.0,font_scale=1.0,language=en,theme=default",
  },
  list: {
    doc: "samples/list/root.json",
    screen: "list_home",
    env: "width=320,height=480,density=1.0,font_scale=1.0,language=en,theme=default",
  },
  widgets: {
    doc: "samples/widgets/root.json",
    screen: "widgets",
    env: "width=320,height=480,density=1.0,font_scale=1.0,language=en,theme=default",
  },
  mixed: {
    doc: "samples/mixed/root.json",
    screen: "mixed_home",
    env: "width=320,height=480,density=1.0,font_scale=1.0,language=en,theme=default",
  },
  image: {
    doc: "samples/image/root.json",
    screen: "image_demo",
    files: ["logo.png"],
    sidecar: "samples/image/root.aot.json",
    env: "width=320,height=480,density=1.0,font_scale=1.0,language=en,theme=default",
  },
  font: {
    doc: "samples/font/root.json",
    screen: "font_demo",
    files: ["fontSet.json", "Telex-Regular.ttf"],
    fontSet: "samples/font/fontSet.json",
    env: "width=320,height=480,density=1.0,font_scale=1.0,language=en,theme=default",
  },
};

const statusEl = document.getElementById("status");

function setStatus(text) {
  statusEl.textContent = text;
}

async function waitForKernel(timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const m = window.Module;
    if (m && typeof m.ccall === "function" &&
        typeof m._jsonui_wasm_runtime_load_json === "function") {
      return m;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("wasm kernel did not initialize in time");
}

function fsPathFor(relative) {
  return "/littlefs/" + relative;
}

function ensureDir(m, path) {
  let current = "";
  for (const part of path.split("/").filter(Boolean)) {
    current += "/" + part;
    try {
      m.FS.mkdir(current);
    } catch (error) {
      const info = m.FS.analyzePath(current);
      if (!info.exists) {
        throw error;
      }
    }
  }
}

function ownString(m, pointer) {
  if (!pointer) {
    return null;
  }
  const text = m.UTF8ToString(pointer);
  m._free(pointer);
  return text;
}

function kernelApi(m) {
  return {
    abiVersion: () => m.ccall("jsonui_wasm_abi_version", "number", [], []),
    runtimeLoadFile: (docPath, screen, env) =>
      m.ccall("jsonui_wasm_runtime_load", "number", ["string", "string", "string"],
        [docPath, screen, env]),
    runtimeRegisterFont: (path) =>
      m.ccall("jsonui_wasm_runtime_register_font", "number", ["string"], [path]),
    runtimeLastError: () => m.ccall("jsonui_wasm_last_error", "string", [], []),
    runtimeDump: () => ownString(m, m.ccall("jsonui_wasm_runtime_dump", "number", [], [])),
    registerI18n: (sidecar) =>
      typeof m._jsonui_wasm_runtime_register_i18n === "function"
        ? m.ccall("jsonui_wasm_runtime_register_i18n", "number", ["string"], [sidecar])
        : 0,
    setLanguage: (language) =>
      typeof m._jsonui_wasm_runtime_set_language === "function"
        ? m.ccall("jsonui_wasm_runtime_set_language", "number", ["string"], [language])
        : 0,
    frame: () => m.ccall("jsonui_wasm_frame", "number", [], []),
    buffer: () => m.ccall("jsonui_wasm_buffer", "number", [], []),
    width: () => m.ccall("jsonui_wasm_width", "number", [], []),
    height: () => m.ccall("jsonui_wasm_height", "number", [], []),
  };
}

async function fetchBytes(url) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error("cannot fetch " + url + ": " + response.status);
  }
  return new Uint8Array(await response.arrayBuffer());
}

async function stage(m, relative) {
  const path = fsPathFor(relative);
  ensureDir(m, path.substring(0, path.lastIndexOf("/")));
  m.FS.writeFile(path, await fetchBytes(relative));
  return path;
}

async function main() {
  const sample = new URLSearchParams(window.location.search).get("sample") || "hello";
  const config = DUMP_SAMPLES[sample];
  if (!config) {
    throw new Error("unknown sample: " + sample);
  }
  const m = await waitForKernel();
  const kernel = kernelApi(m);
  const abi = kernel.abiVersion();
  if (abi !== 1) {
    throw new Error("unsupported wasm kernel ABI: " + abi);
  }
  window.JsonUiKernel = Object.freeze({ abiVersion: abi, ...kernel });

  await stage(m, config.doc);
  for (const file of config.files || []) {
    await stage(m, "samples/" + sample + "/" + file);
  }
  if (config.fontSet) {
    if (!kernel.runtimeRegisterFont(fsPathFor(config.fontSet))) {
      throw new Error("failed to queue font set: " + config.fontSet);
    }
  }

  const rootPath = fsPathFor(config.doc);
  const screen = config.screen || sample;
  if (!kernel.runtimeLoadFile(rootPath, screen, config.env)) {
    throw new Error(kernel.runtimeLastError() || "runtime rejected the document");
  }
  if (config.sidecar && kernel.registerI18n) {
    // i18n sidecars are optional (the AOT golden fixtures do not carry one).
    try {
      const sidecar = new TextDecoder().decode(await fetchBytes(config.sidecar));
      if (kernel.registerI18n(sidecar)) {
        const language = /(?:^|,)language=([^,]*)/.exec(config.env)?.[1] || "en";
        kernel.setLanguage(language);
      }
    } catch (error) {
      // No sidecar staged for this sample; leave the document as-is.
    }
  }
  setStatus("ready");
}

main().catch((error) => setStatus("dump initialization failed: " + error.message));
