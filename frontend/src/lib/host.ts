// The machine Tabellar runs on, which is not always the one the window is open
// on. The server says (GET /session). Hosted is a Tabellar+ server, reached by a
// public name.
export type Host = { mac: boolean; windows: boolean; headless: boolean; keychain: boolean; hosted: boolean };

export const host: Host = { mac: true, windows: false, headless: false, keychain: true, hosted: false };

// A Mac or a PC the user sits at, which installs Ollama, copies codes and
// keeps its own clock; not a server.
export const desktop = () => host.mac || host.windows;
export const machine = () => (host.mac ? "Mac" : host.windows ? "PC" : "server");
export const here = () => `this ${machine()}`;
export const vault = () => (host.keychain ? "the macOS Keychain" : host.windows ? `a file on ${here()} that only your Windows account can open` : `an encrypted file on ${here()}`);
