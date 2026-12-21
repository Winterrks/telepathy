import { control, commandProblem } from '../acp/controls.ts';
import { type OptionsArgs, listOptions, formatOptions } from '../bridge/console.ts';
import type { Peer } from '../core/peers.ts';
import type { ToolResult } from '../core/tools.ts';
import type { ModelChange } from './configure.ts';
import { agentDevice, agentsRequest, answerRemotePermission, findRemoteChild, setRemotePermissionMode, startRemoteAgentTool, stopRemoteAgentTool } from './remote.ts';
import { answerPermissionTool, findChild, type PermissionModeArgs, setPermissionModeTool, type StartArgs, startAgentTool, stopAgentTool } from './tools.ts';

/** Keep the same ownership and device routing for MCP, native OpenCode tools and CLI-owned children. */
export function startChild(self: Peer, args: StartArgs & { device?: string }, standalone = false) {
  return args.device ? startRemoteAgentTool(self, args.device, args, standalone) : startAgentTool(self, args, standalone);
}

const elsewhere = (self: Peer, agent: string) => 'error' in findChild(self, agent) ? findRemoteChild(self, agent) : undefined;

export function stopChild(self: Peer, name: string) {
  const child = elsewhere(self, name);
  return child ? stopRemoteAgentTool(self, child) : stopAgentTool(self, name);
}

export async function answerChild(self: Peer, args: { agent: string; request: string; allow: boolean; always?: boolean }) {
  const child = elsewhere(self, args.agent);
  return child ? answerRemotePermission(self, child, args.request, args.allow, args.always) : answerPermissionTool(self, args);
}

export async function setChildPermissions(self: Peer, args: PermissionModeArgs) {
  const child = elsewhere(self, args.agent);
  return child ? setRemotePermissionMode(self, child, args) : setPermissionModeTool(self, args);
}

const failed = (text: string): ToolResult => ({ text, isError: true });

export async function setModelTool(self: Peer, args: ModelChange & { agent: string }): Promise<ToolResult> {
  const change = { op: 'model' as const, model: args.model, effort: args.effort };
  const problem = commandProblem(change);
  if (problem) return failed(problem);
  const local = findChild(self, args.agent);
  if (!('error' in local)) {
    const result = await control(local, change);
    return result.ok ? { text: result.text } : failed(result.error);
  }
  const child = findRemoteChild(self, args.agent);
  if (!child) return failed(local.error);
  const device = agentDevice(child.device);
  if ('error' in device) return failed(device.error.replace(/^Not started: /, ''));
  const reply = await agentsRequest(device, self, { ...change, address: child.address, createdAt: child.createdAt }, 32_000);
  if (!reply.ok) return failed(reply.error === 'malformed request' ? `Update Telepathy on ${device.slug} to change models.` : reply.error);
  return reply.text ? { text: reply.text } : failed('The other device did not confirm the change.');
}

export async function listOptionsTool(self: Peer, args: OptionsArgs): Promise<ToolResult> {
  try {
    const devices = await listOptions(args, self.cwd);
    return { text: formatOptions(devices), structured: { devices }, ...(devices.every((d) => d.error) ? { isError: true } : {}) };
  } catch (e) {
    return failed((e as Error).message);
  }
}
