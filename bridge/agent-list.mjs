// Declarative multi-agent registry. Adding a new CLI coding agent is one entry in AGENTS.
// Each entry defines its binary name, allowlisted models/efforts, argv builder, and Rex foreground matcher.
import { join } from 'node:path';
import { binUsable } from './claude-bin.mjs';

export const AGENTS = [
  {
    id: 'claude',
    name: 'Claude Code',
    bin: 'claude',
    models: ['best', 'opus', 'sonnet', 'haiku', 'fable', 'opus[1m]', 'sonnet[1m]', 'opusplan'],
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    buildArgv({ model, effort, prompt }) {
      return [...(model ? ['--model', model] : []), ...(effort ? ['--effort', effort] : []), prompt];
    },
    matchForeground(fg) {
      return (
        !!fg &&
        (fg.argv0 === 'claude' || /\/claude$/.test(fg.invoked_path ?? '') || /\/claude\/versions\//.test(fg.path ?? ''))
      );
    },
  },
  {
    id: 'codex',
    name: 'Codex',
    bin: 'codex',
    models: ['gpt-5.3-codex', 'gpt-5.2-codex', 'gpt-5.2', 'o3', 'o4-mini'],
    efforts: ['low', 'medium', 'high', 'xhigh'],
    buildArgv({ model, effort, prompt, dir, hasShot }) {
      // Omit --add-dir: Codex treats it as an additional writable root and exits 1 in untrusted (read-only) folders.
      return [
        ...(model ? ['-m', model] : []),
        ...(effort ? ['-c', `model_reasoning_effort="${effort}"`] : []),
        ...(dir && hasShot ? ['-i', join(dir, 'shot.png')] : []),
        '--',
        prompt,
      ];
    },
    matchForeground(fg) {
      return (
        !!fg &&
        (fg.argv0 === 'codex' ||
          /[/\\]codex(?:\.exe)?$/i.test(fg.invoked_path ?? '') ||
          /[/\\]codex(?:\.exe)?$/i.test(fg.path ?? ''))
      );
    },
  },
  {
    id: 'agy',
    name: 'Antigravity',
    bin: 'agy',
    models: [
      'gemini-4-neon-high',
      'gemini-4-carbon-medium',
      'gemini-4-hydrogen-high',
      'claude-opus-5-5-high',
      'claude-sonnet-5-5-medium',
    ],
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    buildArgv({ model, effort, prompt, dir }) {
      return [
        ...(model ? ['--model', model] : []),
        ...(effort ? ['--effort', effort] : []),
        ...(dir ? ['--add-dir', dir] : []),
        '-i',
        prompt,
      ];
    },
    matchForeground(fg) {
      return (
        !!fg &&
        (fg.argv0 === 'agy' ||
          /[/\\]agy(?:\.exe)?$/i.test(fg.invoked_path ?? '') ||
          /[/\\]agy(?:\.exe)?$/i.test(fg.path ?? ''))
      );
    },
  },
];

export const AGENT_IDS = AGENTS.map((a) => a.id);

export const agentById = (id) => AGENTS.find((a) => a.id === id) ?? null;

export const agentBinEnv = (id) => `PAP_${id.toUpperCase()}_BIN`;

export const extraAgentBins = () => AGENTS.filter((a) => a.id !== 'claude').map((a) => a.bin);

// Agents whose configured binary is an existing executable regular file.
export function detectAgents(bins = {}) {
  return AGENTS.filter((a) => binUsable(bins[a.id]));
}

export const agentList = (found) => found.map(({ id, name, models, efforts }) => ({ id, name, models, efforts }));

export function detectPaneAgent(fg) {
  return AGENTS.find((a) => a.matchForeground(fg))?.id ?? null;
}

export function agentsLine(names) {
  if (!names.length)
    return 'Warning: no coding agent CLI found. Install claude, codex or agy, then run "just install" again.';
  return `Agents found: ${names.join(', ')}.`;
}
