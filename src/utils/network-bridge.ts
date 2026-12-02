/**
 * NIC discovery + NNCP generation for the Network Bridge tool.
 * Supports linux-bridge and ovs-bridge via NMState NodeNetworkConfigurationPolicy.
 */

import { DHCP_IPV4, capPolicyName } from './node-ipv4';
import {
  NadLite,
  bridgePortNames,
  brExUplinkChain,
  configuredAddresses,
  interfaceNames,
  isReservedInterfaceName,
  nadHostInterface,
  nadsByHostInterface,
  nicSharedUse,
  nodeNetFacts,
} from './node-net';

/* ------------------------------------------------------------------ */
/*  Common types                                                       */
/* ------------------------------------------------------------------ */

export type NodeRole = 'control-plane' | 'worker' | 'other';

export type BridgeType = 'linux-bridge' | 'ovs-bridge';

export type Ipv4Mode = 'none' | 'dhcp' | 'static';

export type BridgeIpv4Config = {
  mode: Ipv4Mode;
  address?: string;
  prefixLength?: number;
  gateway?: string;
};

export type NodeKindLite = {
  metadata: {
    name: string;
    labels?: Record<string, string>;
    annotations?: Record<string, string>;
  };
};

/* ------------------------------------------------------------------ */
/*  NMState interface types                                            */
/* ------------------------------------------------------------------ */

export type NmstateVlan = {
  'base-iface'?: string;
  id?: number;
};

export type NmstateBridgePort = {
  name?: string;
  /** Present when this OVS bridge port is a bond. */
  'link-aggregation'?: { mode?: string; port?: Array<string | { name?: string }> };
};

export type NmstateRoute = {
  destination?: string;
  'next-hop-address'?: string;
  'next-hop-interface'?: string;
  'table-id'?: number;
  metric?: number;
};

export type NmstateInterfaceStatus = {
  name?: string;
  type?: string;
  state?: string;
  'mac-address'?: string;
  mtu?: number;
  controller?: string;
  ethernet?: {
    speed?: number;
    'auto-negotiation'?: boolean;
    duplex?: string;
  };
  vlan?: NmstateVlan;
  bridge?: {
    port?: Array<NmstateBridgePort | string>;
    options?: Record<string, unknown>;
  };
  'link-aggregation'?: {
    mode?: string;
    port?: string[];
    options?: Record<string, unknown>;
  };
  ipv4?: {
    enabled?: boolean;
    dhcp?: boolean;
    address?: Array<{ ip?: string; 'prefix-length'?: number }>;
  };
  ipv6?: {
    enabled?: boolean;
    dhcp?: boolean;
    address?: Array<{ ip?: string; 'prefix-length'?: number }>;
  };
  ovs?: Record<string, unknown>;
};

export type NodeNetworkStateKind = {
  apiVersion?: string;
  kind?: string;
  metadata: {
    name: string;
    labels?: Record<string, string>;
  };
  status?: {
    currentState?: {
      interfaces?: NmstateInterfaceStatus[];
      routes?: {
        running?: NmstateRoute[];
        config?: NmstateRoute[];
      };
      ovn?: {
        'bridge-mappings'?: OvnBridgeMappingStatus[];
      };
    };
  };
};

/** One OVN localnet-to-bridge mapping as NMState reports or writes it. */
export type OvnBridgeMappingStatus = {
  localnet?: string;
  bridge?: string;
  state?: string;
};

/* ------------------------------------------------------------------ */
/*  NNCP / NNCE types                                                  */
/* ------------------------------------------------------------------ */

export type K8sCondition = {
  type?: string;
  status?: string;
  reason?: string;
  message?: string;
  lastHeartbeatTime?: string;
  lastTransitionTime?: string;
};

export type NncpDesiredInterface = {
  name?: string;
  type?: string;
  state?: string;
  bridge?: {
    port?: Array<{ name?: string }>;
    options?: Record<string, unknown>;
  };
  vlan?: NmstateVlan;
  'link-aggregation'?: {
    port?: string[];
  };
};

export type NncpResource = {
  apiVersion: string;
  kind: string;
  metadata: {
    name: string;
    labels?: Record<string, string>;
  };
  spec: {
    nodeSelector: Record<string, string>;
    desiredState: Record<string, unknown>;
    maxUnavailable?: number | string;
  };
};

export type NncpKind = {
  apiVersion?: string;
  kind?: string;
  metadata: {
    name: string;
    labels?: Record<string, string>;
    generation?: number;
    resourceVersion?: string;
    uid?: string;
  };
  spec?: {
    nodeSelector?: Record<string, string>;
    desiredState?: {
      interfaces?: NncpDesiredInterface[];
      ovn?: {
        'bridge-mappings'?: OvnBridgeMappingStatus[];
      };
    };
  };
  status?: {
    conditions?: K8sCondition[];
  };
};

export type NnceKind = {
  apiVersion?: string;
  kind?: string;
  metadata: {
    name: string;
    labels?: Record<string, string>;
  };
  status?: {
    policyGeneration?: number;
    conditions?: K8sCondition[];
  };
};

/* ------------------------------------------------------------------ */
/*  MachineConfigPool types                                            */
/* ------------------------------------------------------------------ */

export type LabelSelector = {
  matchLabels?: Record<string, string>;
  matchExpressions?: Array<{
    key: string;
    operator: string;
    values?: string[];
  }>;
};

export type MachineConfigPoolKind = {
  apiVersion?: string;
  kind?: string;
  metadata: {
    name: string;
    labels?: Record<string, string>;
  };
  spec?: {
    paused?: boolean;
    machineConfigSelector?: LabelSelector;
    nodeSelector?: LabelSelector;
  };
  status?: {
    machineCount?: number;
    readyMachineCount?: number;
  };
};

/* ------------------------------------------------------------------ */
/*  Plan types                                                         */
/* ------------------------------------------------------------------ */

export type PlanMessage = {
  key: string;
  values?: Record<string, string>;
};

export type PhysicalNic = {
  id: string;
  nodeName: string;
  nodeRole: NodeRole;
  name: string;
  macAddress: string;
  state: string;
  speedMbps?: number;
  mtu?: number;
  controller?: string;
  type: string;
};

export type McpNicGroup = {
  mcpName: string;
  nodeSelector: Record<string, string>;
  nodeNames: string[];
  fingerprint: string;
  identical: boolean;
  mixed: boolean;
  missingNns: string[];
  noPhysicalNics: boolean;
  /**
   * The pool selects nodes with matchExpressions. A policy nodeSelector only
   * takes labels, so such a pool is targeted node by node.
   */
  selectorHasExpressions: boolean;
};

export type LayoutNic = {
  name: string;
  speedMbps?: number;
  speedMixed: boolean;
  state: string;
  stateMixed: boolean;
  enslavedControllers: string[];
  enslavedNodeCount: number;
  targetNodeCount: number;
  type: string;
  /** Smallest and largest MTU of this NIC across the targeted nodes. */
  mtuMin?: number;
  mtuMax?: number;
};

export type OvnBridgeMapping = {
  localnet: string;
  bridge: string;
};

/* ------------------------------------------------------------------ */
/*  Constants                                                          */
/* ------------------------------------------------------------------ */

const EXCLUDED_TYPES = new Set([
  'loopback',
  'ovs-interface',
  'veth',
  'vlan',
  'vxlan',
  'geneve',
  'dummy',
  'mac-vlan',
  'macvlan',
  'mac-vtap',
  'tun',
  'tap',
  'vrf',
  'ipsec',
  'infiniband',
  'wifi',
]);

const EXCLUDED_NAME =
  /^(lo|veth|cali|flannel|cni|docker|tun|tap|geneve|ovn-|br-|vxlan|dummy|kube-|lxc|nodelocaldns|virbr)/i;

const LINUX_IFACE_NAME = /^[a-zA-Z][a-zA-Z0-9._-]{0,14}$/;
const LOCALNET_NAME = /^[A-Za-z0-9_.-]+$/;

/** OVN-Kubernetes maps its own default network as `physnet:br-ex`. */
export const OVN_DEFAULT_LOCALNET = 'physnet';
const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

export const NNCP_APPLY_TIMEOUT_MS = 300_000;
export const NNCP_APPLY_POLL_MS = 3_000;

export const BRIDGE_TOOL_MANAGED_BY = new Set([
  'oct-network-bridge',
]);

export const BRIDGE_TOOL_NAME_LABEL = 'network-bridge';

/** Label the OCT admission policies use to find objects an extension created. */
export const EXTENSION_LABEL = 'communitytools.io/extension';
export const EXTENSION_ID = 'oct-network-bridge';

/** Labels on every NodeNetworkConfigurationPolicy this tool writes. */
export function bridgeToolLabels(): Record<string, string> {
  return {
    'app.kubernetes.io/managed-by': 'oct-network-bridge',
    'app.kubernetes.io/name': BRIDGE_TOOL_NAME_LABEL,
    [EXTENSION_LABEL]: EXTENSION_ID,
  };
}

/* ------------------------------------------------------------------ */
/*  Error helpers                                                      */
/* ------------------------------------------------------------------ */

export function getK8sErrorMessage(err: unknown): string {
  if (!err) return '';
  if (typeof err === 'string') return err;
  const obj = err as {
    message?: string;
    json?: { message?: string; code?: number };
    status?: number;
  };
  return obj.json?.message || obj.message || String(err);
}

export function getK8sErrorCode(err: unknown): number | undefined {
  const obj = err as { json?: { code?: number }; status?: number; code?: number };
  return obj.json?.code ?? obj.status ?? obj.code;
}

/** The resource's CRD is not installed (the console SDK says "Model does not exist"). */
export function isMissingCrdError(err: unknown): boolean {
  const code = getK8sErrorCode(err);
  if (code === 404) return true;
  const msg = getK8sErrorMessage(err).toLowerCase();
  return (
    msg.includes('could not find the requested resource') ||
    msg.includes('no matches for kind') ||
    msg.includes('model does not exist') ||
    (msg.includes('nodenetworkstate') && msg.includes('not found'))
  );
}

/**
 * The console has no model for the kind: its CRD is missing, or it was just
 * installed and the console has not registered it yet.
 */
export function isModelMissingError(err: unknown): boolean {
  return getK8sErrorMessage(err).toLowerCase().includes('model does not exist');
}

/**
 * NMState status for the page. 'absent' shows the install screen; 'reload'
 * means the CRD exists but the console has no model for it yet (NMState was
 * just installed), so "Model does not exist" must not offer the install again.
 * `crdMissing`/`crdPresent` come from the NodeNetworkState CRD lookup (both
 * false while it loads or cannot be read).
 */
export function nmstateStatus(
  nnsError: unknown,
  crdMissing: boolean,
  crdPresent: boolean,
): 'absent' | 'reload' | 'ok' {
  if (crdMissing) return 'absent';
  if (nnsError && isModelMissingError(nnsError)) return crdPresent ? 'reload' : 'absent';
  if (nnsError && isMissingCrdError(nnsError)) return 'absent';
  return 'ok';
}

export function isForbiddenError(err: unknown): boolean {
  const code = getK8sErrorCode(err);
  if (code === 403) return true;
  const msg = getK8sErrorMessage(err).toLowerCase();
  return msg.includes('forbidden') || msg.includes('cannot list resource');
}

/* ------------------------------------------------------------------ */
/*  Node helpers                                                       */
/* ------------------------------------------------------------------ */

export function nodeRoleFromLabels(labels?: Record<string, string>): NodeRole {
  if (!labels) return 'other';
  if (
    'node-role.kubernetes.io/control-plane' in labels ||
    'node-role.kubernetes.io/master' in labels
  ) {
    return 'control-plane';
  }
  if ('node-role.kubernetes.io/worker' in labels) return 'worker';
  return 'other';
}

export function formatSpeed(mbps?: number): string {
  if (mbps === undefined || mbps <= 0) return '—';
  if (mbps >= 1000) return `${mbps / 1000} Gbps`;
  return `${mbps} Mbps`;
}

/* ------------------------------------------------------------------ */
/*  Selector matchers                                                  */
/* ------------------------------------------------------------------ */

export function nodeMatchesSelector(
  labels: Record<string, string> | undefined,
  selector?: LabelSelector,
): boolean {
  if (!selector) return false;
  const nodeLabels = labels || {};
  const matchLabels = selector.matchLabels || {};
  const exprs = selector.matchExpressions || [];
  if (Object.keys(matchLabels).length === 0 && exprs.length === 0) return false;

  for (const [key, value] of Object.entries(matchLabels)) {
    if (nodeLabels[key] !== value) return false;
  }

  for (const expr of exprs) {
    const present = Object.prototype.hasOwnProperty.call(nodeLabels, expr.key);
    const val = nodeLabels[expr.key];
    const values = expr.values || [];
    switch (expr.operator) {
      case 'In':
        if (!present || !values.includes(val)) return false;
        break;
      case 'NotIn':
        if (present && values.includes(val)) return false;
        break;
      case 'Exists':
        if (!present) return false;
        break;
      case 'DoesNotExist':
        if (present) return false;
        break;
      default:
        return false;
    }
  }
  return true;
}

export function nodeMatchesNncpSelector(
  labels: Record<string, string> | undefined,
  nodeSelector?: Record<string, string>,
): boolean {
  if (!nodeSelector || Object.keys(nodeSelector).length === 0) return true;
  return nodeMatchesSelector(labels, { matchLabels: nodeSelector });
}

export function nodesForMcp(mcp: MachineConfigPoolKind, nodes: NodeKindLite[]): NodeKindLite[] {
  return nodes.filter((n) => nodeMatchesSelector(n.metadata.labels, mcp.spec?.nodeSelector));
}

/* ------------------------------------------------------------------ */
/*  NIC discovery                                                      */
/* ------------------------------------------------------------------ */

function isPhysicalOrBond(iface: NmstateInterfaceStatus): boolean {
  const name = iface.name || '';
  if (!name || EXCLUDED_NAME.test(name)) return false;
  // NetworkManager-unmanaged interfaces (state "ignore"), e.g. the host side of
  // pod veths, are reported as ethernet. They differ per node and made pools
  // look like they had mixed NIC layouts.
  if ((iface.state || '').toLowerCase() === 'ignore') return false;
  const type = (iface.type || '').toLowerCase();
  if (EXCLUDED_TYPES.has(type)) return false;
  if (type === 'linux-bridge' || type === 'ovs-bridge') return false;
  if (type && type !== 'ethernet' && type !== 'bond') return false;
  return true;
}

/**
 * Extract physical ethernet + bond interfaces from NNS.
 * Bridges often sit on top of bonds, so bonds are valid bridge ports.
 */
export function physicalNicsFromNns(
  nnsList: NodeNetworkStateKind[],
  nodes: NodeKindLite[],
): PhysicalNic[] {
  const nodeByName = new Map(nodes.map((n) => [n.metadata.name, n]));
  const nics: PhysicalNic[] = [];

  for (const nns of nnsList) {
    const nodeName = nns.metadata.name;
    const node = nodeByName.get(nodeName);
    const role = nodeRoleFromLabels(node?.metadata.labels || nns.metadata.labels);
    const interfaces = nns.status?.currentState?.interfaces || [];

    for (const iface of interfaces) {
      if (!isPhysicalOrBond(iface) || !iface.name) continue;
      const speed = iface.ethernet?.speed;
      nics.push({
        id: `${nodeName}/${iface.name}`,
        nodeName,
        nodeRole: role,
        name: iface.name,
        macAddress: iface['mac-address'] || '—',
        state: iface.state || 'unknown',
        speedMbps: typeof speed === 'number' && speed > 0 ? speed : undefined,
        mtu: iface.mtu,
        controller: iface.controller,
        type: (iface.type || 'ethernet').toLowerCase(),
      });
    }
  }

  nics.sort((a, b) => {
    const nodeCmp = a.nodeName.localeCompare(b.nodeName);
    if (nodeCmp !== 0) return nodeCmp;
    return a.name.localeCompare(b.name);
  });

  return nics;
}

export function fingerprintNicNames(names: string[]): string {
  return Array.from(new Set(names.filter(Boolean)))
    .sort()
    .join(',');
}

function nicsForNode(allNics: PhysicalNic[], nodeName: string): PhysicalNic[] {
  return allNics.filter((n) => n.nodeName === nodeName);
}

function mcpSortKey(name: string): string {
  if (name === 'master') return '0-master';
  if (name === 'worker') return '1-worker';
  return `2-${name}`;
}

export function buildMcpNicGroups(
  mcps: MachineConfigPoolKind[],
  nodes: NodeKindLite[],
  allNics: PhysicalNic[],
  nnsNames: Set<string>,
): McpNicGroup[] {
  const groups = mcps.map((mcp) => {
    const mcpName = mcp.metadata.name;
    const matchLabels = mcp.spec?.nodeSelector?.matchLabels || {};
    const members = nodesForMcp(mcp, nodes);
    const nodeNames = members.map((n) => n.metadata.name).sort();
    const missingNns = nodeNames.filter((name) => !nnsNames.has(name));
    const fps = new Set<string>();
    let noPhysicalNics = nodeNames.length > 0 && missingNns.length === 0;

    for (const name of nodeNames) {
      if (!nnsNames.has(name)) continue;
      const names = nicsForNode(allNics, name).map((n) => n.name);
      const fp = fingerprintNicNames(names);
      fps.add(fp);
      if (fp) noPhysicalNics = false;
    }

    const identical =
      nodeNames.length > 0 && missingNns.length === 0 && fps.size === 1 && !fps.has('');
    const fingerprint = identical ? Array.from(fps)[0] : '';
    const mixed =
      nodeNames.length > 0 && missingNns.length === 0 && (fps.size > 1 || fps.has(''));

    return {
      mcpName,
      nodeSelector: { ...matchLabels },
      nodeNames,
      fingerprint,
      identical,
      mixed,
      missingNns,
      noPhysicalNics,
      selectorHasExpressions: (mcp.spec?.nodeSelector?.matchExpressions || []).length > 0,
    };
  });

  groups.sort((a, b) => mcpSortKey(a.mcpName).localeCompare(mcpSortKey(b.mcpName)));
  return groups;
}

export function uniqueNodeNames(groups: McpNicGroup[]): string[] {
  return Array.from(new Set(groups.flatMap((g) => g.nodeNames))).sort();
}

export function canSelectMcpWith(selected: McpNicGroup[], candidate: McpNicGroup): boolean {
  if (!candidate.identical) return false;
  if (selected.length === 0) return true;
  return selected.every((g) => g.identical && g.fingerprint === candidate.fingerprint);
}

export function isControlPlaneMcp(group: McpNicGroup): boolean {
  if (group.mcpName === 'master') return true;
  const keys = Object.keys(group.nodeSelector);
  return (
    keys.includes('node-role.kubernetes.io/master') ||
    keys.includes('node-role.kubernetes.io/control-plane')
  );
}

export function layoutNicsForNodes(
  allNics: PhysicalNic[],
  nodeNames: string[],
  nicNames: string[],
): LayoutNic[] {
  const target = new Set(nodeNames);
  const ordered = [...nicNames].sort();
  return ordered.map((name) => {
    const rows = allNics.filter((n) => n.name === name && target.has(n.nodeName));
    const speeds = Array.from(
      new Set(
        rows.map((n) => n.speedMbps).filter((s): s is number => typeof s === 'number' && s > 0),
      ),
    );
    const states = Array.from(new Set(rows.map((n) => n.state || 'unknown')));
    const enslaved = rows.filter((n) => n.controller);
    const controllers = Array.from(
      new Set(enslaved.map((n) => n.controller).filter((c): c is string => Boolean(c))),
    );
    const types = Array.from(new Set(rows.map((n) => n.type)));
    const mtus = rows.map((n) => n.mtu).filter((m): m is number => typeof m === 'number' && m > 0);
    return {
      name,
      speedMbps: speeds.length === 1 ? speeds[0] : undefined,
      speedMixed: speeds.length > 1,
      state: states.length === 1 ? states[0] : 'mixed',
      stateMixed: states.length > 1,
      enslavedControllers: controllers,
      enslavedNodeCount: enslaved.length,
      targetNodeCount: nodeNames.length,
      type: types.length === 1 ? types[0] : 'ethernet',
      mtuMin: mtus.length > 0 ? Math.min(...mtus) : undefined,
      mtuMax: mtus.length > 0 ? Math.max(...mtus) : undefined,
    };
  });
}

/* ------------------------------------------------------------------ */
/*  MTU                                                                */
/* ------------------------------------------------------------------ */

export const MTU_MIN = 576;
export const MTU_JUMBO = 9000;
export const MTU_DEFAULT = 1500;
export const MTU_MAX = 9216;

/**
 * Largest MTU the bridge can use without changing the NIC: the smallest MTU of
 * the port on the targeted nodes. undefined when NMState reports no MTU.
 */
export function portMtuLimit(
  nnsList: NodeNetworkStateKind[],
  portName: string,
  nodeNames: string[],
): { limit?: number; lowNodes: string[] } {
  const target = new Set(nodeNames);
  const perNode: Array<{ node: string; mtu: number }> = [];
  for (const nns of nnsList) {
    if (!target.has(nns.metadata.name)) continue;
    const iface = nnsInterfaces(nns).find(
      (i) => i.name === portName && (i.type || '').toLowerCase() !== 'ovs-interface',
    );
    if (typeof iface?.mtu === 'number' && iface.mtu > 0) perNode.push({ node: nns.metadata.name, mtu: iface.mtu });
  }
  if (perNode.length === 0) return { limit: undefined, lowNodes: [] };
  const limit = Math.min(...perNode.map((p) => p.mtu));
  const lowNodes = limit < MTU_JUMBO ? perNode.filter((p) => p.mtu < MTU_JUMBO).map((p) => p.node).sort() : [];
  return { limit, lowNodes };
}

/**
 * How the port MTU compares with jumbo frames (any MTU above 1500): 'full'
 * at 9000 or more, 'partial' above 1500 but below 9000 (jumbo frames up to
 * the port MTU), 'none' at 1500 or less, 'unknown' when not reported.
 */
export function jumboSupport(limit: number | undefined): 'unknown' | 'full' | 'partial' | 'none' {
  if (!limit) return 'unknown';
  if (limit >= MTU_JUMBO) return 'full';
  return limit > MTU_DEFAULT ? 'partial' : 'none';
}

/** 9000 (jumbo frames) when the port allows it everywhere, else the port's MTU. */
export function suggestMtu(limit?: number): number {
  if (!limit) return MTU_DEFAULT;
  return limit >= MTU_JUMBO ? MTU_JUMBO : limit;
}

export function validateMtu(mtu: number, limit: number | undefined, port: string): PlanMessage | undefined {
  if (!Number.isInteger(mtu) || mtu < MTU_MIN || mtu > MTU_MAX) {
    return { key: 'MTU must be a whole number from {{min}} to {{max}}.', values: { min: String(MTU_MIN), max: String(MTU_MAX) } };
  }
  if (limit && mtu > limit) {
    return {
      key: 'MTU {{mtu}} is larger than the MTU of {{port}} ({{limit}}). This tool does not change NIC settings; use {{limit}} or less.',
      values: { mtu: String(mtu), port, limit: String(limit) },
    };
  }
  return undefined;
}

/* ------------------------------------------------------------------ */
/*  Existing bridge discovery                                          */
/* ------------------------------------------------------------------ */

function nnsInterfaces(nns: NodeNetworkStateKind): NmstateInterfaceStatus[] {
  return nns.status?.currentState?.interfaces || [];
}

export type ExistingBridge = {
  name: string;
  type: BridgeType;
  ports: string[];
  nodeName: string;
};

export function existingBridgesFromNns(nnsList: NodeNetworkStateKind[]): ExistingBridge[] {
  const bridges: ExistingBridge[] = [];
  for (const nns of nnsList) {
    const nodeName = nns.metadata.name;
    for (const iface of nnsInterfaces(nns)) {
      if (!iface.name) continue;
      const type = (iface.type || '').toLowerCase();
      if (type !== 'linux-bridge' && type !== 'ovs-bridge') continue;
      bridges.push({
        name: iface.name,
        type: type as BridgeType,
        ports: bridgePortNames(iface),
        nodeName,
      });
    }
  }
  return bridges;
}

/* ------------------------------------------------------------------ */
/*  Bridge inventory (cross-reference NNS bridges with NNCPs)          */
/* ------------------------------------------------------------------ */

export type BridgeInventoryItem = {
  name: string;
  type: BridgeType;
  ports: string[];
  nodeNames: string[];
  nncpNames: string[];
  managedByTool: boolean;
  inNns: boolean;
  nncpAlreadyAbsent: boolean;
  brExNodeNames: string[];
  dependentNames: string[];
  canRemove: boolean;
  blockReason?: PlanMessage;
  vlanId?: number;
};

function isBridgeIface(iface: { type?: string }): boolean {
  const t = (iface.type || '').toLowerCase();
  return t === 'linux-bridge' || t === 'ovs-bridge';
}

export function isManagedByBridgeTool(nncp: NncpKind): boolean {
  const labels = nncp.metadata.labels || {};
  if (BRIDGE_TOOL_MANAGED_BY.has(labels['app.kubernetes.io/managed-by'] || '')) return true;
  if (labels[EXTENSION_LABEL] === EXTENSION_ID) return true;
  return labels['app.kubernetes.io/name'] === BRIDGE_TOOL_NAME_LABEL;
}

function nncpBridgeInterfaces(nncp: NncpKind): NncpDesiredInterface[] {
  return (nncp.spec?.desiredState?.interfaces || []).filter((iface) => isBridgeIface(iface));
}

function nncpDefinesBridge(nncp: NncpKind, bridgeName: string): boolean {
  return nncpBridgeInterfaces(nncp).some((iface) => iface.name === bridgeName);
}

function nncpBridgeState(nncp: NncpKind, bridgeName: string): string {
  const iface = nncpBridgeInterfaces(nncp).find((i) => i.name === bridgeName);
  return (iface?.state || '').toLowerCase();
}

export function nncpAppliesToAnyNode(
  nncp: NncpKind,
  nodes: NodeKindLite[],
  nodeNames: string[],
): boolean {
  const want = new Set(nodeNames);
  return nodes.some(
    (n) =>
      want.has(n.metadata.name) &&
      nodeMatchesNncpSelector(n.metadata.labels, nncp.spec?.nodeSelector),
  );
}

export function nodesMatchingNncp(nncp: NncpKind, nodes: NodeKindLite[]): string[] {
  return nodes
    .filter((n) => nodeMatchesNncpSelector(n.metadata.labels, nncp.spec?.nodeSelector))
    .map((n) => n.metadata.name)
    .sort();
}

export function brExCarrierNodes(
  nnsList: NodeNetworkStateKind[],
  bridgeName: string,
  nodeNames: string[],
): string[] {
  const want = new Set(nodeNames);
  const hits: string[] = [];
  for (const nns of nnsList) {
    const node = nns.metadata.name;
    if (!want.has(node)) continue;
    if (brExUplinkChain(nns).has(bridgeName)) hits.push(node);
  }
  return hits.sort();
}

function bridgeDependentsOnNode(nns: NodeNetworkStateKind, bridgeName: string): string[] {
  const ifaces = nnsInterfaces(nns);
  const bridgeIface = ifaces.find(
    (i) => i.name === bridgeName && isBridgeIface(i),
  );
  const ownPorts = new Set(bridgeIface ? bridgePortNames(bridgeIface) : []);

  const names = new Set<string>();
  for (const iface of ifaces) {
    if (!iface.name || iface.name === bridgeName) continue;
    const type = (iface.type || '').toLowerCase();
    if (type === 'ethernet' || type === 'bond') continue;
    if (ownPorts.has(iface.name)) continue;
    if (iface.vlan?.['base-iface'] === bridgeName) names.add(iface.name);
    if (bridgePortNames(iface).includes(bridgeName)) names.add(iface.name);
    if (iface.controller === bridgeName) names.add(iface.name);
  }
  return Array.from(names).sort();
}

export function listBridgeInventory(opts: {
  nnsList: NodeNetworkStateKind[];
  nncps: NncpKind[];
  nodes: NodeKindLite[];
  scopeNodeNames: string[];
}): BridgeInventoryItem[] {
  const scope = new Set(opts.scopeNodeNames);
  const scopedNodes = opts.nodes.filter((n) => scope.has(n.metadata.name));
  const byName = new Map<
    string,
    {
      type: BridgeType;
      ports: Set<string>;
      nodeNames: Set<string>;
      nncpNames: Set<string>;
      managedByTool: boolean;
      absentNncps: number;
      bridgeNncps: number;
      vlanId?: number;
    }
  >();

  const ensure = (name: string, type: BridgeType) => {
    let row = byName.get(name);
    if (!row) {
      row = {
        type,
        ports: new Set(),
        nodeNames: new Set(),
        nncpNames: new Set(),
        managedByTool: false,
        absentNncps: 0,
        bridgeNncps: 0,
      };
      byName.set(name, row);
    }
    return row;
  };

  for (const nns of opts.nnsList) {
    if (!scope.has(nns.metadata.name)) continue;
    for (const iface of nnsInterfaces(nns)) {
      if (!iface.name || !isBridgeIface(iface)) continue;
      const type = (iface.type || '').toLowerCase() as BridgeType;
      const row = ensure(iface.name, type);
      row.nodeNames.add(nns.metadata.name);
      bridgePortNames(iface).forEach((p) => row.ports.add(p));
    }
  }

  for (const nncp of opts.nncps) {
    if (!nncpAppliesToAnyNode(nncp, scopedNodes.length ? scopedNodes : opts.nodes, opts.scopeNodeNames)) {
      continue;
    }
    for (const iface of nncpBridgeInterfaces(nncp)) {
      if (!iface.name) continue;
      const type = (iface.type || '').toLowerCase() as BridgeType;
      const row = ensure(iface.name, type);
      row.nncpNames.add(nncp.metadata.name);
      row.bridgeNncps += 1;
      if ((iface.state || '').toLowerCase() === 'absent') row.absentNncps += 1;
      if (isManagedByBridgeTool(nncp)) row.managedByTool = true;
      if (iface.bridge?.port) {
        iface.bridge.port.forEach((p) => {
          if (p.name) row.ports.add(p.name);
        });
      }
    }
  }

  const items: BridgeInventoryItem[] = [];
  Array.from(byName.keys())
    .sort()
    .forEach((name) => {
      const row = byName.get(name)!;
      const nncpNames = Array.from(row.nncpNames).sort();
      const matching = opts.nncps.filter((n) => nncpNames.includes(n.metadata.name));
      const applyNodes = new Set<string>(row.nodeNames);
      if (matching.length === 0) {
        opts.scopeNodeNames.forEach((n) => applyNodes.add(n));
      } else {
        matching.forEach((nncp) => {
          nodesMatchingNncp(nncp, opts.nodes).forEach((n) => applyNodes.add(n));
        });
      }

      const brExNodeNames = brExCarrierNodes(opts.nnsList, name, Array.from(applyNodes));
      const dependent = new Set<string>();
      for (const nns of opts.nnsList) {
        if (!applyNodes.has(nns.metadata.name) && !row.nodeNames.has(nns.metadata.name)) continue;
        bridgeDependentsOnNode(nns, name).forEach((d) => dependent.add(d));
      }
      const unmanagedDependents = Array.from(dependent).sort();

      const inNns = row.nodeNames.size > 0;
      const nncpAlreadyAbsent = row.bridgeNncps > 0 && row.absentNncps === row.bridgeNncps;
      let blockReason: PlanMessage | undefined;
      if (brExNodeNames.length > 0) {
        blockReason = {
          key: 'Cannot remove {{name}}: it carries br-ex (cluster default network) on {{nodes}}.',
          values: { name, nodes: brExNodeNames.join(', ') },
        };
      } else if (unmanagedDependents.length > 0 && inNns) {
        blockReason = {
          key: 'Cannot remove {{name}}: dependents still use it ({{dependents}}). Remove those first.',
          values: { name, dependents: unmanagedDependents.join(', ') },
        };
      }

      items.push({
        name,
        type: row.type,
        ports: Array.from(row.ports).sort(),
        nodeNames: Array.from(row.nodeNames).sort(),
        nncpNames,
        managedByTool: row.managedByTool,
        inNns,
        nncpAlreadyAbsent,
        brExNodeNames,
        dependentNames: unmanagedDependents,
        canRemove: !blockReason,
        blockReason,
        vlanId: row.vlanId,
      });
    });

  return items;
}

/* ------------------------------------------------------------------ */
/*  Validation                                                         */
/* ------------------------------------------------------------------ */

export function validateBridgeName(name: string): PlanMessage | undefined {
  const trimmed = name.trim();
  if (!trimmed) return { key: 'Bridge name is required' };
  if (trimmed.length > 15) return { key: 'Bridge name must be 15 characters or fewer' };
  if (!LINUX_IFACE_NAME.test(trimmed)) {
    return {
      key: 'Bridge name must start with a letter and use only letters, digits, underscore, dot, or hyphen',
    };
  }
  if (isReservedInterfaceName(trimmed)) {
    return { key: 'Bridge name {{name}} is reserved for OpenShift networking', values: { name: trimmed } };
  }
  return undefined;
}

export function validateIpv4(ipv4: BridgeIpv4Config): PlanMessage | undefined {
  if (ipv4.mode !== 'static') return undefined;
  if (!ipv4.address || !IPV4.test(ipv4.address.trim())) {
    return { key: 'Enter a valid IPv4 address' };
  }
  const prefix = ipv4.prefixLength ?? 24;
  if (!Number.isInteger(prefix) || prefix < 1 || prefix > 32) {
    return { key: 'Prefix length must be an integer from 1 to 32' };
  }
  if (ipv4.gateway && !IPV4.test(ipv4.gateway.trim())) {
    return { key: 'Enter a valid gateway IPv4 address, or leave it empty' };
  }
  return undefined;
}

export function validateVlanId(vlanId: string): PlanMessage | undefined {
  const n = parseInt(vlanId, 10);
  if (!Number.isInteger(n) || n < 1 || n > 4094) {
    return { key: 'VLAN ID must be an integer from 1 to 4094' };
  }
  return undefined;
}

/** Localnet-to-bridge mappings NodeNetworkState reports on the given nodes. */
export function existingBridgeMappings(
  nnsList: NodeNetworkStateKind[],
  nodeNames: string[],
): Array<{ localnet: string; bridge: string; node: string }> {
  const want = new Set(nodeNames);
  const out: Array<{ localnet: string; bridge: string; node: string }> = [];
  for (const nns of nnsList) {
    if (!want.has(nns.metadata.name)) continue;
    for (const m of nns.status?.currentState?.ovn?.['bridge-mappings'] || []) {
      if (m.localnet) out.push({ localnet: m.localnet, bridge: m.bridge || '', node: nns.metadata.name });
    }
  }
  return out;
}

/**
 * OVN bridge mappings for a new OVS bridge. NMState replaces the mapping of a
 * localnet that already exists, so `physnet` (OVN-Kubernetes' own
 * `physnet:br-ex`) or a localnet already mapped to another bridge on the
 * targeted nodes would take that network away: cluster egress and the gateway
 * break. A localnet already mapped to this same bridge name, or to a bridge
 * that no longer exists on that node (left over from a removed bridge), is fine.
 */
export function validateOvnMappings(opts: {
  mappings: OvnBridgeMapping[];
  bridgeName: string;
  nnsList: NodeNetworkStateKind[];
  nodeNames: string[];
}): PlanMessage[] {
  const issues: PlanMessage[] = [];
  const localnets = Array.from(new Set(opts.mappings.map((m) => m.localnet.trim()).filter(Boolean)));
  if (localnets.length === 0) {
    issues.push({ key: 'At least one OVN bridge mapping with a localnet name is required for OVS bridges' });
    return issues;
  }
  const liveBridges = new Set(existingBridgesFromNns(opts.nnsList).map((b) => `${b.nodeName}/${b.name}`));
  const existing = existingBridgeMappings(opts.nnsList, opts.nodeNames).filter((m) =>
    liveBridges.has(`${m.node}/${m.bridge}`),
  );
  const bridgeName = opts.bridgeName.trim();
  for (const localnet of localnets) {
    if (!LOCALNET_NAME.test(localnet)) {
      issues.push({
        key: 'Localnet name {{localnet}} can only use letters, digits, dot, underscore and hyphen.',
        values: { localnet },
      });
    } else if (localnet === OVN_DEFAULT_LOCALNET) {
      issues.push({
        key: 'Localnet name {{localnet}} is reserved: OVN-Kubernetes maps it to br-ex for the cluster network. Pick another name.',
        values: { localnet },
      });
    } else {
      const taken = existing.filter((m) => m.localnet === localnet && m.bridge !== bridgeName);
      if (taken.length > 0) {
        issues.push({
          key: 'Localnet {{localnet}} is already mapped to {{bridges}} on {{nodes}}. Mapping it to this bridge would take that network over; pick another name.',
          values: {
            localnet,
            bridges: Array.from(new Set(taken.map((m) => m.bridge || '?'))).sort().join(', '),
            nodes: Array.from(new Set(taken.map((m) => m.node))).sort().join(', '),
          },
        });
      }
    }
  }
  return issues;
}

/* ------------------------------------------------------------------ */
/*  Name helpers                                                       */
/* ------------------------------------------------------------------ */

export function sanitizeK8sName(raw: string): string {
  const s = raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  // NNCP names double as the nmstate.io/policy label value on enactments (max 63).
  return capPolicyName(s || 'netbridge');
}

/**
 * Interface names in use on the nodes (any type, plus bridge ports) or in
 * policies for them. A new bridge must not reuse any of them: a Linux bridge
 * named like an existing NIC or bond would retype that interface.
 */
export function collectUsedBridgeNames(
  nnsList: NodeNetworkStateKind[],
  nncps: NncpKind[],
  nodes: NodeKindLite[],
  nodeNames: string[],
): Set<string> {
  const want = new Set(nodeNames);
  const used = new Set<string>();
  for (const nns of nnsList) {
    if (want.has(nns.metadata.name)) interfaceNames(nns).forEach((n) => used.add(n));
  }
  const nodeByName = new Map(nodes.map((n) => [n.metadata.name, n]));
  for (const nncp of nncps) {
    const applies = Array.from(want).some((name) => {
      const node = nodeByName.get(name);
      return node ? nodeMatchesNncpSelector(node.metadata.labels, nncp.spec?.nodeSelector) : false;
    });
    if (applies) {
      for (const iface of nncp.spec?.desiredState?.interfaces || []) {
        if (iface.name) used.add(iface.name);
        bridgePortNames(iface).forEach((p) => used.add(p));
      }
    }
  }
  return used;
}

export function suggestBridgeName(
  used: Set<string>,
  bridgeType: BridgeType,
): string {
  const prefix = bridgeType === 'ovs-bridge' ? 'ovs-br' : 'br';
  for (let i = 1; i < 100; i += 1) {
    const candidate = `${prefix}${i}`;
    if (!used.has(candidate)) return candidate;
  }
  return `${prefix}99`;
}

/* ------------------------------------------------------------------ */
/*  NNCP target planning                                               */
/* ------------------------------------------------------------------ */

export type NncpTarget = {
  mcpName?: string;
  nodeSelector: Record<string, string>;
  nodeNames: string[];
};

function sameNodeSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const as = [...a].sort();
  const bs = [...b].sort();
  return as.every((v, i) => v === bs[i]);
}

function pairwiseDisjoint(sets: string[][]): boolean {
  const seen = new Set<string>();
  for (const s of sets) {
    for (const n of s) {
      if (seen.has(n)) return false;
      seen.add(n);
    }
  }
  return true;
}

export function planNncpTargets(groups: McpNicGroup[]): {
  mode: 'mcp' | 'per-node';
  targets: NncpTarget[];
} {
  if (groups.length === 0) return { mode: 'mcp', targets: [] };
  const union = uniqueNodeNames(groups);
  const hasSelector = (g: McpNicGroup) =>
    Object.keys(g.nodeSelector).length > 0 && !g.selectorHasExpressions;
  const covers = groups.filter((g) => sameNodeSet(g.nodeNames, union) && hasSelector(g));
  if (covers.length > 0) {
    const cover =
      covers.find((g) => g.mcpName === 'worker') ||
      covers.find((g) => 'node-role.kubernetes.io/worker' in g.nodeSelector) ||
      [...covers].sort((a, b) => a.mcpName.localeCompare(b.mcpName))[0];
    return {
      mode: 'mcp',
      targets: [
        {
          mcpName: cover.mcpName,
          nodeSelector: cover.nodeSelector,
          nodeNames: union,
        },
      ],
    };
  }
  if (pairwiseDisjoint(groups.map((g) => g.nodeNames)) && groups.every(hasSelector)) {
    return {
      mode: 'mcp',
      targets: groups.map((g) => ({
        mcpName: g.mcpName,
        nodeSelector: g.nodeSelector,
        nodeNames: g.nodeNames,
      })),
    };
  }
  return {
    mode: 'per-node',
    targets: union.map((nodeName) => ({
      nodeSelector: { 'kubernetes.io/hostname': nodeName },
      nodeNames: [nodeName],
    })),
  };
}

/**
 * A warning when only matchExpressions on a selected pool force one policy
 * per node (a policy nodeSelector takes labels only, and the pool's labels
 * alone would reach nodes outside the pool).
 */
export function matchExpressionsWarning(groups: McpNicGroup[]): PlanMessage | undefined {
  const pools = groups.filter((g) => g.selectorHasExpressions);
  if (pools.length === 0 || planNncpTargets(groups).mode !== 'per-node') return undefined;
  if (planNncpTargets(groups.map((g) => ({ ...g, selectorHasExpressions: false }))).mode !== 'mcp') return undefined;
  return {
    key: 'Pool {{pools}} selects its nodes with matchExpressions, which a policy nodeSelector cannot express, so one policy is created per node. Nodes that join the pool later are not covered.',
    values: { pools: pools.map((g) => g.mcpName).join(', ') },
  };
}

/* ------------------------------------------------------------------ */
/*  NNCP generation — linux-bridge and ovs-bridge                      */
/* ------------------------------------------------------------------ */

function ipv4Spec(ipv4: BridgeIpv4Config): Record<string, unknown> {
  if (ipv4.mode === 'dhcp') {
    return { ...DHCP_IPV4 };
  }
  if (ipv4.mode === 'static') {
    return {
      enabled: true,
      dhcp: false,
      address: [
        {
          ip: ipv4.address!.trim(),
          'prefix-length': ipv4.prefixLength ?? 24,
        },
      ],
    };
  }
  return { enabled: false };
}

export type BuildBridgeNncpOpts = {
  bridgeName: string;
  bridgeType: BridgeType;
  portName: string;
  vlanTag?: number;
  vlanBaseIface?: string;
  bridgeOptions: {
    stp?: boolean;
    mcastSnooping?: boolean;
    allowExtraPatchPorts?: boolean;
  };
  ovnBridgeMappings?: OvnBridgeMapping[];
  ipv4: BridgeIpv4Config;
  nodeSelector: Record<string, string>;
  policyName: string;
  /**
   * MTU of the VLAN interface and the Linux bridge. OVS bridges have no MTU of
   * their own (OVN localnet networks set theirs), so only the VLAN interface
   * gets it there. Never applied to the port NIC itself.
   */
  mtu?: number;
};

export function buildBridgeDesiredState(opts: BuildBridgeNncpOpts): Record<string, unknown> {
  const interfaces: Record<string, unknown>[] = [];

  if (opts.bridgeType === 'linux-bridge') {
    let actualPort = opts.portName;

    if (opts.vlanTag && opts.vlanTag > 0) {
      const vlanIfaceName = `${opts.vlanBaseIface || opts.portName}.${opts.vlanTag}`;
      interfaces.push({
        name: vlanIfaceName,
        type: 'vlan',
        state: 'up',
        ...(opts.mtu ? { mtu: opts.mtu } : {}),
        vlan: {
          'base-iface': opts.vlanBaseIface || opts.portName,
          id: opts.vlanTag,
        },
      });
      actualPort = vlanIfaceName;
    }

    const bridgeOpts: Record<string, unknown> = {};
    if (opts.bridgeOptions.stp !== undefined) {
      bridgeOpts.stp = { enabled: opts.bridgeOptions.stp };
    }

    interfaces.push({
      name: opts.bridgeName,
      type: 'linux-bridge',
      state: 'up',
      ...(opts.mtu ? { mtu: opts.mtu } : {}),
      ipv4: ipv4Spec(opts.ipv4),
      ipv6: { enabled: false },
      bridge: {
        port: [{ name: actualPort }],
        options: Object.keys(bridgeOpts).length > 0 ? bridgeOpts : undefined,
      },
    });
  } else {
    const bridgeOpts: Record<string, unknown> = {};
    if (opts.bridgeOptions.stp !== undefined) {
      bridgeOpts.stp = opts.bridgeOptions.stp;
    }
    if (opts.bridgeOptions.mcastSnooping !== undefined) {
      bridgeOpts['mcast-snooping-enable'] = opts.bridgeOptions.mcastSnooping;
    }

    let actualPort = opts.portName;
    if (opts.vlanTag && opts.vlanTag > 0) {
      const vlanIfaceName = `${opts.vlanBaseIface || opts.portName}.${opts.vlanTag}`;
      interfaces.push({
        name: vlanIfaceName,
        type: 'vlan',
        state: 'up',
        ...(opts.mtu ? { mtu: opts.mtu } : {}),
        vlan: {
          'base-iface': opts.vlanBaseIface || opts.portName,
          id: opts.vlanTag,
        },
      });
      actualPort = vlanIfaceName;
    }

    interfaces.push({
      name: opts.bridgeName,
      type: 'ovs-bridge',
      state: 'up',
      ipv4: ipv4Spec(opts.ipv4),
      ipv6: { enabled: false },
      bridge: {
        // nmstate 2.x: allow-extra-patch-ports is a bridge property, not an
        // option (under options it fails: "unknown field").
        ...(opts.bridgeOptions.allowExtraPatchPorts !== undefined
          ? { 'allow-extra-patch-ports': opts.bridgeOptions.allowExtraPatchPorts }
          : {}),
        port: [{ name: actualPort }],
        options: Object.keys(bridgeOpts).length > 0 ? bridgeOpts : undefined,
      },
    });
  }

  const desired: Record<string, unknown> = { interfaces };

  if (opts.ipv4.mode === 'static' && opts.ipv4.gateway?.trim()) {
    desired.routes = {
      config: [
        {
          destination: '0.0.0.0/0',
          'next-hop-address': opts.ipv4.gateway.trim(),
          'next-hop-interface': opts.bridgeName,
          'table-id': 254,
        },
      ],
    };
  }

  if (opts.bridgeType === 'ovs-bridge' && opts.ovnBridgeMappings && opts.ovnBridgeMappings.length > 0) {
    desired['ovn'] = {
      'bridge-mappings': opts.ovnBridgeMappings.map((m) => ({
        localnet: m.localnet.trim(),
        // Always this bridge (the form's copy of the name may be untrimmed).
        bridge: opts.bridgeName,
        state: 'present',
      })),
    };
  }

  return desired;
}

export function buildBridgeNncp(opts: BuildBridgeNncpOpts): NncpResource {
  return {
    apiVersion: 'nmstate.io/v1',
    kind: 'NodeNetworkConfigurationPolicy',
    metadata: {
      name: opts.policyName,
      labels: bridgeToolLabels(),
    },
    spec: {
      nodeSelector: opts.nodeSelector,
      // One node at a time: a mistake never takes several nodes' networks
      // (and ODF/Ceph members) down together.
      maxUnavailable: NNCP_MAX_UNAVAILABLE,
      desiredState: buildBridgeDesiredState(opts),
    },
  };
}

/** Nodes NMState reconfigures at once for policies written by this tool. */
export const NNCP_MAX_UNAVAILABLE = 1;

/* ------------------------------------------------------------------ */
/*  Shared ports                                                       */
/* ------------------------------------------------------------------ */

/** What else uses a NIC on one node. */
export type PortUse = {
  node: string;
  /** VLAN interfaces on the NIC (e.g. bond0.<vlan>), excluding the ones listed as ignored. */
  vlanChildren: string[];
  /** The NIC is part of br-ex (the cluster default network). */
  carriesBrEx: boolean;
  /** NADs (namespace/name) whose pods sit directly on the NIC or its VLANs. */
  nads: string[];
};

/**
 * Changing what a NIC is attached to (adding it to a bridge, or removing it
 * from one) makes NetworkManager re-activate it, which tears down and rebuilds
 * everything on top of it: VLAN interfaces (ODF's Multus networks, br-ex on a
 * VLAN) and the macvlan interfaces inside pods, which do not come back. Returns
 * the nodes where one of the NICs is shared like that. `nadsByHost` comes from
 * nadsByHostInterface, built once per pass; br-ex's chain is read once per node.
 */
export function portUses(
  nnsList: NodeNetworkStateKind[],
  portNames: string[],
  nodeNames: string[],
  nadsByHost: Map<string, string[]>,
  ignore: string[] = [],
): PortUse[] {
  const ports = portNames.filter(Boolean);
  if (ports.length === 0) return [];
  const want = new Set(nodeNames);
  const uses: PortUse[] = [];
  for (const nns of nnsList) {
    const node = nns.metadata.name;
    if (!want.has(node)) continue;
    const chain = brExUplinkChain(nns);
    for (const portName of ports) {
      const { vlanChildren, nads: nadUsers } = nicSharedUse(nns, portName, nadsByHost, ignore);
      const carriesBrEx = chain.has(portName);
      if (vlanChildren.length || nadUsers.length || carriesBrEx) {
        uses.push({ node, vlanChildren, carriesBrEx, nads: nadUsers });
      }
    }
  }
  return uses.sort((a, b) => a.node.localeCompare(b.node));
}

export function summarizePortUses(uses: PortUse[]): { vlanChildren: string[]; brExNodes: string[]; nads: string[]; nodes: string[] } {
  return {
    vlanChildren: Array.from(new Set(uses.flatMap((u) => u.vlanChildren))).sort(),
    brExNodes: uses.filter((u) => u.carriesBrEx).map((u) => u.node),
    nads: Array.from(new Set(uses.flatMap((u) => u.nads))).sort(),
    nodes: uses.map((u) => u.node),
  };
}

/* ------------------------------------------------------------------ */
/*  Port eligibility                                                   */
/* ------------------------------------------------------------------ */

/**
 * Why a NIC cannot be a bridge port on some of the targeted nodes. These are
 * hard blocks, not confirmations. `vlanOk`: a VLAN interface on the NIC can
 * still be bridged, because only that new interface is created and the NIC
 * itself is not touched.
 */
export type PortBlock = {
  reason: 'bond-member' | 'ovs-bond-member' | 'enslaved' | 'br-ex' | 'default-route';
  vlanOk: boolean;
  nodes: string[];
  message: PlanMessage;
};

const notOvsInternal = (i: NmstateInterfaceStatus) => (i.type || '').toLowerCase() !== 'ovs-interface';

const PORT_BLOCK_ORDER: PortBlock['reason'][] = ['bond-member', 'ovs-bond-member', 'enslaved', 'br-ex', 'default-route'];

/**
 * Hard blocks for using each of `portNames` as the bridge port on the given
 * nodes (each node is read once):
 * - a member of a Linux or OVS bond (the NIC belongs to its bond; a VLAN on a
 *   bond member bypasses the bond too), so it cannot be used at all;
 * - a NIC that is already a port of another bridge, is part of br-ex (the
 *   cluster default network) or holds the node's primary default route of an
 *   IP family (see primaryDefaultRouteInterfaces): bridging the whole NIC
 *   would take it from its owner or cut the node off. A VLAN interface on it
 *   is fine.
 * Other NICs are not blocked. An IP address on the NIC is only a warning
 * (see portAddressWarning).
 */
export function portBlocksForNics(
  nnsList: NodeNetworkStateKind[],
  portNames: string[],
  nodeNames: string[],
): Map<string, PortBlock[]> {
  const want = new Set(nodeNames);
  const found = new Map<string, Map<PortBlock['reason'], { nodes: string[]; details: string[] }>>();
  const add = (port: string, reason: PortBlock['reason'], node: string, details: string[] = []) => {
    const byReason = found.get(port) || new Map<PortBlock['reason'], { nodes: string[]; details: string[] }>();
    const entry = byReason.get(reason) || { nodes: [], details: [] };
    if (!entry.nodes.includes(node)) entry.nodes.push(node);
    details.forEach((d) => !entry.details.includes(d) && entry.details.push(d));
    byReason.set(reason, entry);
    found.set(port, byReason);
  };

  for (const nns of nnsList) {
    const node = nns.metadata.name;
    if (!want.has(node)) continue;
    const ifaces = nnsInterfaces(nns);
    const facts = nodeNetFacts(nns);
    // Without br-ex the chain is only the default-route interface: report that as the default route.
    const chain = facts.hasBrEx ? facts.brExChain : new Set<string>();
    for (const portName of portNames) {
      const nic = ifaces.find((i) => i.name === portName && notOvsInternal(i));
      if (!nic) continue;
      const ovsBond = facts.ovsBondOf.get(portName);
      if (ovsBond) {
        // Its controller is the OVS bridge; it is a bond member all the same.
        add(portName, 'ovs-bond-member', node, [ovsBond]);
      } else if (nic.controller) {
        const controllerType = (ifaces.find((i) => i.name === nic.controller && notOvsInternal(i))?.type || '').toLowerCase();
        if (controllerType === 'bond') add(portName, 'bond-member', node, [nic.controller]);
        // A port of br-ex itself is reported once, as br-ex.
        else if (!chain.has(nic.controller)) add(portName, 'enslaved', node, [nic.controller]);
      }
      if (chain.has(portName)) add(portName, 'br-ex', node);
      // The primary default route on br-ex is covered by the chain above.
      else if (facts.primaryRoutes.has(portName)) add(portName, 'default-route', node);
    }
  }

  const out = new Map<string, PortBlock[]>();
  for (const portName of portNames) {
    const byReason = found.get(portName);
    if (!byReason) continue;
    out.set(
      portName,
      PORT_BLOCK_ORDER.filter((reason) => byReason.has(reason)).map((reason) => {
        const { nodes, details } = byReason.get(reason)!;
        const values = { port: portName, nodes: nodes.sort().join(', '), detail: details.join(', ') };
        const vlanOk = reason !== 'bond-member' && reason !== 'ovs-bond-member';
        return { reason, vlanOk, nodes, message: portBlockMessage(reason, values) };
      }),
    );
  }
  return out;
}

/** {@link portBlocksForNics} for one port. */
export function portBlocks(nnsList: NodeNetworkStateKind[], portName: string, nodeNames: string[]): PortBlock[] {
  if (!portName) return [];
  return portBlocksForNics(nnsList, [portName], nodeNames).get(portName) || [];
}

function portBlockMessage(reason: PortBlock['reason'], values: Record<string, string>): PlanMessage {
  switch (reason) {
    case 'bond-member':
      return { key: '{{port}} is a member of bond {{detail}} on {{nodes}}. Select the bond instead, or leave those nodes out.', values };
    case 'ovs-bond-member':
      return { key: '{{port}} is a member of OVS bond {{detail}} on {{nodes}}. Neither the NIC nor a VLAN interface on it can be bridged without bypassing the bond; leave those nodes out.', values };
    case 'enslaved':
      return { key: '{{port}} is already a port of {{detail}} on {{nodes}}. Bridging the whole NIC would take it away from there; use a VLAN interface on it, or leave those nodes out.', values };
    case 'br-ex':
      return { key: '{{port}} carries br-ex, the cluster default network, on {{nodes}}. Bridging the whole NIC would cut those nodes off; use a VLAN interface on it.', values };
    default:
      return { key: '{{port}} carries the default route on {{nodes}}. Bridging the whole NIC would cut those nodes off; use a VLAN interface on it.', values };
  }
}

/** The blocks that apply: all of them for the whole NIC, only the hard ones for a VLAN interface on it. */
export function portBlockIssues(blocks: PortBlock[], useVlan: boolean): PlanMessage[] {
  return blocks.filter((b) => !useVlan || !b.vlanOk).map((b) => b.message);
}

/**
 * Warning (not a block) for bridging a whole NIC that has an IP address on
 * some targeted nodes. Often it is only a DHCP lease from NetworkManager's
 * automatic profile on a spare NIC, but the address goes away once the NIC
 * joins the bridge: the tool does not move it to the bridge.
 */
export function portAddressWarning(
  nnsList: NodeNetworkStateKind[],
  portName: string,
  nodeNames: string[],
): PlanMessage | undefined {
  if (!portName) return undefined;
  const want = new Set(nodeNames);
  const nodes: string[] = [];
  const addresses: string[] = [];
  for (const nns of nnsList) {
    if (!want.has(nns.metadata.name)) continue;
    const nic = nnsInterfaces(nns).find((i) => i.name === portName && notOvsInternal(i));
    const found = nic ? configuredAddresses(nic) : [];
    if (found.length === 0) continue;
    nodes.push(nns.metadata.name);
    addresses.push(...found);
  }
  if (nodes.length === 0) return undefined;
  return {
    key: '{{port}} has the address {{addresses}} on {{nodes}}. The address goes away once the NIC joins the bridge: this tool does not move it to the bridge. Often it is only a DHCP address from the automatic NetworkManager profile of a spare NIC; if something uses it, bridge a VLAN interface on {{port}} instead.',
    values: { port: portName, addresses: Array.from(new Set(addresses)).join(', '), nodes: nodes.sort().join(', ') },
  };
}

/** Nodes where a VLAN interface with this exact name already exists. */
export function existingInterfaceNodes(nnsList: NodeNetworkStateKind[], ifaceName: string, nodeNames: string[]): string[] {
  const want = new Set(nodeNames);
  return nnsList
    .filter((n) => want.has(n.metadata.name) && nnsInterfaces(n).some((i) => i.name === ifaceName))
    .map((n) => n.metadata.name)
    .sort();
}

/* ------------------------------------------------------------------ */
/*  Bridge removal                                                     */
/* ------------------------------------------------------------------ */

export type BridgeRemovePlan = {
  bridgeName: string;
  desiredState: Record<string, unknown>;
  targetNodeNames: string[];
  patchPolicyNames: string[];
  createPolicies: NncpResource[];
  deletePolicyNames: string[];
  skipApply: boolean;
  issues: PlanMessage[];
  warnings: PlanMessage[];
  /** Whole-NIC ports of this bridge that other networks also use (see portUses). */
  sharedPorts: PortUse[];
  /**
   * Desired state for each of the tool's own policies that Remove patches: the
   * bridge plus the VLAN interface and OVN mappings that policy created.
   */
  patchDesiredStates: Record<string, Record<string, unknown>>;
  /** VLAN interfaces and localnets the tool created with the bridge that Remove takes away too. */
  cleanupInterfaces: string[];
  cleanupLocalnets: string[];
};

/**
 * The live removal plan differs from the one the Remove dialog showed (shared
 * NICs, what else is removed, which policies are patched, created or deleted):
 * the user has to look at it and confirm again.
 */
export function removePlanChanged(shown: BridgeRemovePlan | null, live: BridgeRemovePlan): boolean {
  if (!shown) return true;
  const sorted = (xs: string[]) => [...xs].sort();
  const key = (p: BridgeRemovePlan) =>
    JSON.stringify({
      sharedPorts: sorted(p.sharedPorts.map((u) => JSON.stringify({ ...u, vlanChildren: sorted(u.vlanChildren), nads: sorted(u.nads) }))),
      cleanupInterfaces: sorted(p.cleanupInterfaces),
      cleanupLocalnets: sorted(p.cleanupLocalnets),
      patch: sorted(p.patchPolicyNames),
      create: sorted(p.createPolicies.map((c) => c.metadata.name)),
      delete: sorted(p.deletePolicyNames),
      skipApply: p.skipApply,
    });
  return key(shown) !== key(live);
}

export function buildAbsentBridgeDesiredState(opts: {
  bridgeName: string;
  bridgeType: BridgeType;
  /** VLAN interfaces this tool created as the bridge's port. */
  vlanInterfaces?: string[];
  /** OVN localnets this tool mapped to the bridge. `physnet` is never set absent. */
  localnets?: string[];
}): Record<string, unknown> {
  // physnet is OVN-Kubernetes' own br-ex mapping: absent, it takes the cluster network down.
  const localnets = (opts.localnets || []).filter((l) => l.trim() !== OVN_DEFAULT_LOCALNET);
  const desired: Record<string, unknown> = {
    interfaces: [
      {
        name: opts.bridgeName,
        type: opts.bridgeType,
        state: 'absent',
      },
      ...(opts.vlanInterfaces || []).map((name) => ({ name, type: 'vlan', state: 'absent' })),
    ],
  };
  if (localnets.length > 0) {
    desired.ovn = { 'bridge-mappings': localnets.map((localnet) => ({ localnet, state: 'absent' })) };
  }
  return desired;
}

/**
 * What one of the tool's own policies created next to the bridge: the VLAN
 * interface in front of it (`<port>.<vlan>`) and its OVN bridge mappings.
 * The policy is the record; the tool writes nothing else into it. Anything
 * something else now uses is kept and reported.
 */
function toolCreatedLeftovers(
  policy: NncpKind,
  ctx: {
    bridgeName: string;
    ownPolicyNames: Set<string>;
    nncps: NncpKind[];
    nads: NadLite[];
    nnsList: NodeNetworkStateKind[];
    nodes: NodeKindLite[];
  },
): { vlanInterfaces: string[]; localnets: string[]; kept: PlanMessage[] } {
  const desired = policy.spec?.desiredState;
  const policyNodes = nodesMatchingNncp(policy, ctx.nodes);
  const nodeNns = ctx.nnsList.filter((n) => policyNodes.includes(n.metadata.name));
  // Other policies on the same nodes (one on other nodes does not use the interface here).
  const otherPolicies = ctx.nncps.filter(
    (n) => !ctx.ownPolicyNames.has(n.metadata.name) && nodesMatchingNncp(n, ctx.nodes).some((node) => policyNodes.includes(node)),
  );
  const vlanInterfaces: string[] = [];
  const localnets: string[] = [];
  const kept: PlanMessage[] = [];

  for (const iface of desired?.interfaces || []) {
    const name = iface.name;
    if (!name || (iface.type || '').toLowerCase() !== 'vlan' || vlanInterfaces.includes(name)) continue;
    const users = new Set<string>();
    otherPolicies
      .filter((n) =>
        (n.spec?.desiredState?.interfaces || []).some((i) => i.name === name && (i.state || '').toLowerCase() !== 'absent'),
      )
      .forEach((n) => users.add(n.metadata.name));
    ctx.nads.filter((n) => nadHostInterface(n) === name).forEach((n) => users.add(`${n.metadata.namespace || ''}/${n.metadata.name}`));
    for (const nns of nodeNns) {
      for (const i of nnsInterfaces(nns)) {
        if (i.name && i.vlan?.['base-iface'] === name) users.add(i.name);
        if (i.name === name && i.controller && i.controller !== ctx.bridgeName) users.add(i.controller);
      }
    }
    if (users.size > 0) {
      kept.push({
        key: 'VLAN interface {{name}} stays: {{users}} also use it.',
        values: { name, users: Array.from(users).sort().join(', ') },
      });
    } else {
      vlanInterfaces.push(name);
    }
  }

  const mappedNow = existingBridgeMappings(nodeNns, policyNodes);
  for (const m of desired?.ovn?.['bridge-mappings'] || []) {
    const localnet = m.localnet;
    if (!localnet || localnets.includes(localnet)) continue;
    if (m.bridge && m.bridge.trim() !== ctx.bridgeName) continue;
    if (localnet.trim() === OVN_DEFAULT_LOCALNET) {
      kept.push({ key: 'OVN mapping {{localnet}} stays: it is the cluster default network.', values: { localnet } });
      continue;
    }
    const elsewhere = mappedNow.filter((e) => e.localnet === localnet && e.bridge !== ctx.bridgeName);
    if (elsewhere.length > 0) {
      kept.push({
        key: 'OVN mapping {{localnet}} stays: it now points to {{bridges}}.',
        values: { localnet, bridges: Array.from(new Set(elsewhere.map((e) => e.bridge || '?'))).sort().join(', ') },
      });
    } else {
      localnets.push(localnet);
    }
  }
  return { vlanInterfaces, localnets, kept };
}

export function planBridgeRemoval(opts: {
  item: BridgeInventoryItem;
  selectedGroups: McpNicGroup[];
  nodes: NodeKindLite[];
  nnsList: NodeNetworkStateKind[];
  nncps: NncpKind[];
  scopeNodeNames: string[];
  nads?: NadLite[];
}): BridgeRemovePlan {
  const bridgeName = opts.item.name;
  const issues: PlanMessage[] = [];
  const warnings: PlanMessage[] = [];
  const empty: BridgeRemovePlan = {
    bridgeName,
    desiredState: { interfaces: [] },
    targetNodeNames: [],
    patchPolicyNames: [],
    createPolicies: [],
    deletePolicyNames: [],
    skipApply: false,
    issues,
    warnings,
    sharedPorts: [],
    patchDesiredStates: {},
    cleanupInterfaces: [],
    cleanupLocalnets: [],
  };

  if (!bridgeName) {
    issues.push({ key: 'Bridge name is required' });
    return empty;
  }

  const matchingNncps = opts.nncps.filter((nncp) => {
    if (!nncpDefinesBridge(nncp, bridgeName)) return false;
    return nncpAppliesToAnyNode(nncp, opts.nodes, opts.scopeNodeNames);
  });

  const applyNodes = new Set<string>();
  if (matchingNncps.length > 0) {
    matchingNncps.forEach((nncp) => {
      nodesMatchingNncp(nncp, opts.nodes).forEach((n) => applyNodes.add(n));
    });
  } else if (opts.selectedGroups.length > 0) {
    uniqueNodeNames(opts.selectedGroups).forEach((n) => applyNodes.add(n));
  } else {
    opts.scopeNodeNames.forEach((n) => applyNodes.add(n));
  }

  const targetNodeNames = Array.from(applyNodes).sort();
  const brExNodes = brExCarrierNodes(opts.nnsList, bridgeName, targetNodeNames);
  if (brExNodes.length > 0) {
    issues.push({
      key: 'Cannot remove {{name}}: it carries br-ex (cluster default network) on {{nodes}}.',
      values: { name: bridgeName, nodes: brExNodes.join(', ') },
    });
    return { ...empty, targetNodeNames };
  }

  const stillPresentPolicies = matchingNncps.filter(
    (n) => nncpBridgeState(n, bridgeName) !== 'absent',
  );
  const foreignPresent = stillPresentPolicies.filter((n) => !isManagedByBridgeTool(n));
  if (foreignPresent.length > 0) {
    issues.push({
      key: 'Cannot remove {{name}}: policy {{policies}} still defines this bridge and was not created by Network Bridge.',
      values: {
        name: bridgeName,
        policies: foreignPresent.map((p) => p.metadata.name).join(', '),
      },
    });
    return { ...empty, targetNodeNames };
  }

  const desiredState = buildAbsentBridgeDesiredState({
    bridgeName,
    bridgeType: opts.item.type,
  });

  const stillInNns = opts.nnsList.some(
    (nns) =>
      applyNodes.has(nns.metadata.name) &&
      nnsInterfaces(nns).some((iface) => iface.name === bridgeName && isBridgeIface(iface)),
  );
  const alreadyAbsent =
    !stillInNns && matchingNncps.length > 0 && stillPresentPolicies.length === 0;

  // Whole-NIC ports (ethernet/bond) of this bridge that other networks also
  // use. Removing the bridge re-activates them, like adding it did. Ports that
  // are VLAN interfaces created for this bridge are not shared.
  const sharedPorts: PortUse[] = [];
  const nadsByHost = nadsByHostInterface(opts.nads || []);
  for (const nns of opts.nnsList) {
    if (!applyNodes.has(nns.metadata.name)) continue;
    const ifaces = nnsInterfaces(nns);
    const bridge = ifaces.find((iface) => iface.name === bridgeName && isBridgeIface(iface));
    const nicPorts = (bridge ? bridgePortNames(bridge) : []).filter((port) => {
      const type = (ifaces.find((i) => i.name === port)?.type || '').toLowerCase();
      return type === 'ethernet' || type === 'bond';
    });
    sharedPorts.push(...portUses([nns], nicPorts, [nns.metadata.name], nadsByHost));
  }

  const ours = matchingNncps.filter(isManagedByBridgeTool);
  const patchPolicyNames: string[] = [];
  const deletePolicyNames: string[] = [];
  const createPolicies: NncpResource[] = [];

  if (alreadyAbsent) {
    ours.forEach((n) => deletePolicyNames.push(n.metadata.name));
    return {
      bridgeName,
      desiredState,
      targetNodeNames,
      patchPolicyNames,
      createPolicies,
      deletePolicyNames,
      skipApply: true,
      issues,
      warnings,
      sharedPorts: [],
      patchDesiredStates: {},
      cleanupInterfaces: [],
      cleanupLocalnets: [],
    };
  }

  // Each of the tool's policies also takes away the VLAN interface and OVN
  // mappings it created. Per policy: the same bridge name can exist on other
  // nodes with a different port.
  const patchDesiredStates: Record<string, Record<string, unknown>> = {};
  const cleanupInterfaces = new Set<string>();
  const cleanupLocalnets = new Set<string>();
  if (ours.length > 0) {
    const ownPolicyNames = new Set(ours.map((n) => n.metadata.name));
    ours.forEach((n) => {
      patchPolicyNames.push(n.metadata.name);
      deletePolicyNames.push(n.metadata.name);
      const leftovers = toolCreatedLeftovers(n, {
        bridgeName,
        ownPolicyNames,
        nncps: opts.nncps,
        nads: opts.nads || [],
        nnsList: opts.nnsList,
        nodes: opts.nodes,
      });
      leftovers.vlanInterfaces.forEach((v) => cleanupInterfaces.add(v));
      leftovers.localnets.forEach((l) => cleanupLocalnets.add(l));
      leftovers.kept.forEach((k) => {
        if (!warnings.some((w) => w.key === k.key && JSON.stringify(w.values) === JSON.stringify(k.values))) warnings.push(k);
      });
      patchDesiredStates[n.metadata.name] = buildAbsentBridgeDesiredState({
        bridgeName,
        bridgeType: opts.item.type,
        vlanInterfaces: leftovers.vlanInterfaces,
        localnets: leftovers.localnets,
      });
    });
  } else {
    const groups = opts.selectedGroups.filter((g) => g.identical);
    let mode: 'mcp' | 'per-node';
    let targets: NncpTarget[];
    if (groups.length > 0) {
      const planned = planNncpTargets(groups);
      mode = planned.mode;
      targets = planned.targets;
    } else {
      mode = 'per-node';
      targets = targetNodeNames.map((nodeName) => ({
        nodeSelector: { 'kubernetes.io/hostname': nodeName },
        nodeNames: [nodeName],
      }));
    }

    if (targets.length === 0) {
      issues.push({ key: 'Select at least one MachineConfigPool' });
      return { ...empty, targetNodeNames };
    }

    const mcpSuffix = groups
      .map((g) => g.mcpName)
      .sort()
      .join('-');

    targets.forEach((target) => {
      let name: string;
      if (mode === 'per-node') {
        name = sanitizeK8sName(`${bridgeName}-absent-${target.nodeNames[0]}`);
      } else if (targets.length === 1) {
        name = sanitizeK8sName(`${bridgeName}-absent-${mcpSuffix || 'nodes'}`);
      } else {
        name = sanitizeK8sName(`${bridgeName}-absent-${target.mcpName || 'node'}`);
      }
      createPolicies.push({
        apiVersion: 'nmstate.io/v1',
        kind: 'NodeNetworkConfigurationPolicy',
        metadata: {
          name,
          labels: bridgeToolLabels(),
        },
        spec: {
          nodeSelector: target.nodeSelector,
          maxUnavailable: NNCP_MAX_UNAVAILABLE,
          desiredState,
        },
      });
      deletePolicyNames.push(name);
    });
  }

  return {
    bridgeName,
    desiredState,
    targetNodeNames,
    patchPolicyNames,
    createPolicies,
    deletePolicyNames,
    skipApply: false,
    issues,
    warnings,
    sharedPorts,
    patchDesiredStates,
    cleanupInterfaces: Array.from(cleanupInterfaces).sort(),
    cleanupLocalnets: Array.from(cleanupLocalnets).sort(),
  };
}

/* ------------------------------------------------------------------ */
/*  NNCP apply helpers                                                 */
/* ------------------------------------------------------------------ */

function k8sCondition(
  conditions: K8sCondition[] | undefined,
  type: string,
) {
  return (conditions || []).find((c) => c.type === type);
}

export function nncesForPolicy(nnces: NnceKind[], policyName: string): NnceKind[] {
  return nnces.filter((e) => (e.metadata.labels || {})['nmstate.io/policy'] === policyName);
}

export function nncpApplyOutcome(
  nncp: NncpKind,
  opts: { minGeneration: number; startedAtMs: number; nnces?: NnceKind[] },
): 'pending' | 'success' | 'failed' {
  const gen = nncp.metadata.generation ?? 0;
  const available = k8sCondition(nncp.status?.conditions, 'Available');
  const degraded = k8sCondition(nncp.status?.conditions, 'Degraded');
  const progressing = k8sCondition(nncp.status?.conditions, 'Progressing');

  if (degraded?.status === 'True') {
    const hb = Date.parse(degraded.lastHeartbeatTime || degraded.lastTransitionTime || '') || 0;
    if (hb >= opts.startedAtMs - 1000 || (degraded.reason || '').toLowerCase().includes('fail')) {
      return 'failed';
    }
  }

  const enactments = nncesForPolicy(opts.nnces || [], nncp.metadata.name);
  if (enactments.length > 0) {
    const failed = enactments.some((e) => {
      const failing = k8sCondition(e.status?.conditions, 'Failing');
      const eGen = e.status?.policyGeneration ?? 0;
      return failing?.status === 'True' && eGen >= opts.minGeneration;
    });
    if (failed) return 'failed';
    const allReady = enactments.every((e) => {
      const eGen = e.status?.policyGeneration ?? 0;
      const av = k8sCondition(e.status?.conditions, 'Available');
      return eGen >= opts.minGeneration && av?.status === 'True';
    });
    if (allReady) return 'success';
    return 'pending';
  }

  if (progressing?.status === 'True') return 'pending';

  if (
    gen >= opts.minGeneration &&
    available?.status === 'True' &&
    (available.reason === 'SuccessfullyConfigured' || !available.reason)
  ) {
    const hb = Date.parse(available.lastHeartbeatTime || available.lastTransitionTime || '') || 0;
    if (hb >= opts.startedAtMs - 2000) return 'success';
  }

  return 'pending';
}

export function nncpFailMessage(nncp: NncpKind): string {
  const degraded = k8sCondition(nncp.status?.conditions, 'Degraded');
  return degraded?.message || degraded?.reason || 'NMState failed to apply the policy';
}

export function nnceProgressSummary(
  nnces: NnceKind[],
  policyName: string,
  minGeneration: number,
): { ready: number; total: number } {
  const list = nncesForPolicy(nnces, policyName);
  const ready = list.filter((e) => {
    const gen = e.status?.policyGeneration ?? 0;
    const available = k8sCondition(e.status?.conditions, 'Available');
    return gen >= minGeneration && available?.status === 'True';
  }).length;
  return { ready, total: list.length };
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
