// Every terminal a new session can start in, in the order offered when none was chosen before (D5).
// os: where it is offered. app: the macOS bundle, found in config.appDirs. bin: the CLI, an absolute path in
// config.bins[id] (install writes it). On macOS an entry with an app is found by the app, every other one by its bin.
// Rex is found by `rex ls` (targets/rex.mjs), not here.
export const TERMINALS = [
  { id: 'rex', name: 'Rex', os: ['darwin', 'linux'] },
  { id: 'iterm2', name: 'iTerm2', os: ['darwin'], app: 'iTerm.app' },
  { id: 'ghostty', name: 'Ghostty', os: ['darwin', 'linux'], app: 'Ghostty.app', bin: 'ghostty' },
  { id: 'kitty', name: 'kitty', os: ['darwin', 'linux'], app: 'kitty.app', bin: 'kitty' },
  { id: 'wezterm', name: 'WezTerm', os: ['darwin', 'linux', 'win32'], app: 'WezTerm.app', bin: 'wezterm' },
  { id: 'alacritty', name: 'Alacritty', os: ['darwin', 'linux', 'win32'], app: 'Alacritty.app', bin: 'alacritty' },
  { id: 'rio', name: 'Rio', os: ['darwin', 'linux', 'win32'], app: 'Rio.app', bin: 'rio' },
  { id: 'tmux', name: 'tmux', os: ['darwin', 'linux'], bin: 'tmux' },
  { id: 'zellij', name: 'Zellij', os: ['darwin', 'linux'], bin: 'zellij' },
  { id: 'gnome-terminal', name: 'GNOME Terminal', os: ['linux'], bin: 'gnome-terminal' },
  { id: 'konsole', name: 'Konsole', os: ['linux'], bin: 'konsole' },
  { id: 'terminal', name: 'Terminal', os: ['darwin'], app: 'Terminal.app' },
  { id: 'x-terminal-emulator', name: 'x-terminal-emulator', os: ['linux'], bin: 'x-terminal-emulator' },
  { id: 'wt', name: 'Windows Terminal', os: ['win32'], bin: 'wt' },
];
export const TERMINAL_IDS = TERMINALS.map((t) => t.id);
// The CLIs install looks up on this OS (rex and claude are looked up on their own).
export const terminalBins = (platform) =>
  TERMINALS.filter((t) => t.bin && t.os.includes(platform) && !(platform === 'darwin' && t.app)).map((t) => t.bin);
// The env override of config.bins[id], e.g. PAP_GNOME_TERMINAL_BIN.
export const binEnv = (id) => `PAP_${id.toUpperCase().replaceAll('-', '_')}_BIN`;
