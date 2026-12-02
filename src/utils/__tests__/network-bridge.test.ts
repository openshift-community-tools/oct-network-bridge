import { describe, expect, it, vi } from 'vitest';

import {
  BridgeRemovePlan,
  removePlanChanged,
  jumboSupport,
  isMissingCrdError,
  nmstateStatus,
  BridgeInventoryItem,
  EXTENSION_LABEL,
  MachineConfigPoolKind,
  NmstateInterfaceStatus,
  NncpKind,
  NodeKindLite,
  NodeNetworkStateKind,
  buildAbsentBridgeDesiredState,
  buildBridgeNncp,
  buildMcpNicGroups,
  collectUsedBridgeNames,
  matchExpressionsWarning,
  physicalNicsFromNns,
  planNncpTargets,
  portBlocksForNics,
  suggestBridgeName,
  validateBridgeName,
  isManagedByBridgeTool,
  planBridgeRemoval,
  buildBridgeDesiredState,
  portAddressWarning,
  portBlockIssues,
  portBlocks,
  portUses,
  validateOvnMappings,
} from '../network-bridge';
import { NadLite, nadsByHostInterface } from '../node-net';

/* ---- fixtures ---- */

function nnsFor(
  node: string,
  interfaces: NmstateInterfaceStatus[],
  extra: {
    defaultVia?: string;
    /** More default routes: [interface, metric]. */
    defaultRoutes?: Array<[string, number]>;
    mappings?: Array<{ localnet: string; bridge: string }>;
  } = {},
): NodeNetworkStateKind {
  const defaults: Array<[string, number]> = [
    ...(extra.defaultVia ? [[extra.defaultVia, 0] as [string, number]] : []),
    ...(extra.defaultRoutes || []),
  ];
  return {
    metadata: { name: node },
    status: {
      currentState: {
        interfaces,
        routes: defaults.length
          ? {
              running: defaults.map(([iface, metric]) => ({
                destination: '0.0.0.0/0',
                'next-hop-interface': iface,
                metric,
                'table-id': 254,
              })),
            }
          : undefined,
        ...(extra.mappings ? { ovn: { 'bridge-mappings': extra.mappings } } : {}),
      },
    },
  };
}

const node = (name: string): NodeKindLite => ({
  metadata: { name, labels: { 'kubernetes.io/hostname': name, 'node-role.kubernetes.io/worker': '' } },
});

const toolLabels = {
  'app.kubernetes.io/managed-by': 'oct-network-bridge',
  'app.kubernetes.io/name': 'network-bridge',
};

function inventoryItem(name: string, type: 'linux-bridge' | 'ovs-bridge' = 'linux-bridge'): BridgeInventoryItem {
  return {
    name,
    type,
    ports: [],
    nodeNames: [],
    nncpNames: [],
    managedByTool: true,
    inNns: true,
    nncpAlreadyAbsent: false,
    brExNodeNames: [],
    dependentNames: [],
    canRemove: true,
  };
}

/* ---- labels ---- */

describe('NNCP labels', () => {
  it('labels created policies with the extension label', () => {
    const nncp = buildBridgeNncp({
      bridgeName: 'br1',
      bridgeType: 'linux-bridge',
      portName: 'ens4',
      bridgeOptions: {},
      ipv4: { mode: 'none' },
      nodeSelector: { 'node-role.kubernetes.io/worker': '' },
      policyName: 'br1-worker',
    });
    expect(nncp.metadata.labels).toMatchObject({ ...toolLabels, [EXTENSION_LABEL]: 'oct-network-bridge' });
  });

  it('labels the absent policies Remove creates for bridges without a tool policy', () => {
    const plan = planBridgeRemoval({
      item: { ...inventoryItem('br9'), managedByTool: false },
      selectedGroups: [],
      nodes: [node('w1')],
      nnsList: [nnsFor('w1', [{ name: 'br9', type: 'linux-bridge', state: 'up', bridge: { port: [{ name: 'ens5' }] } }])],
      nncps: [],
      scopeNodeNames: ['w1'],
    });
    expect(plan.issues).toEqual([]);
    expect(plan.createPolicies).toHaveLength(1);
    expect(plan.createPolicies[0].metadata.labels?.[EXTENSION_LABEL]).toBe('oct-network-bridge');
  });

  it('recognises policies that only carry the extension label', () => {
    const nncp: NncpKind = { metadata: { name: 'x', labels: { [EXTENSION_LABEL]: 'oct-network-bridge' } } };
    expect(isManagedByBridgeTool(nncp)).toBe(true);
    expect(isManagedByBridgeTool({ metadata: { name: 'y', labels: { [EXTENSION_LABEL]: 'oct-network-bond' } } })).toBe(false);
  });
});

/* ---- M-NET-4: ports that cannot be bridged ---- */

/** br-ex on bond0.10 (VLAN), bond0 = eth1 + eth2, free NIC ens4, ens5 with an address. */
function vlanBrExNode(name: string): NodeNetworkStateKind {
  return nnsFor(
    name,
    [
      { name: 'eth1', type: 'ethernet', state: 'up', controller: 'bond0' },
      { name: 'eth2', type: 'ethernet', state: 'up', controller: 'bond0' },
      { name: 'bond0', type: 'bond', state: 'up', 'link-aggregation': { port: ['eth1', 'eth2'] } },
      { name: 'bond0.10', type: 'vlan', state: 'up', vlan: { 'base-iface': 'bond0', id: 10 }, controller: 'br-ex' },
      { name: 'br-ex', type: 'ovs-bridge', state: 'up', bridge: { port: [{ name: 'bond0.10' }, { name: 'br-ex' }] } },
      { name: 'br-ex', type: 'ovs-interface', state: 'up', controller: 'br-ex', ipv4: { enabled: true, address: [{ ip: '10.0.0.11', 'prefix-length': 24 }] } },
      { name: 'ens4', type: 'ethernet', state: 'up', ipv4: { enabled: true, dhcp: true, address: [] }, ipv6: { enabled: true, address: [{ ip: 'fe80::1', 'prefix-length': 64 }] } },
      { name: 'ens5', type: 'ethernet', state: 'up', ipv4: { enabled: true, address: [{ ip: '192.0.2.5', 'prefix-length': 24 }] } },
      { name: 'ens6', type: 'ethernet', state: 'up', controller: 'br7' },
      { name: 'br7', type: 'linux-bridge', state: 'up', bridge: { port: [{ name: 'ens6' }] } },
    ],
    { defaultVia: 'br-ex' },
  );
}

/** br-ex directly on ens3 (single NIC). */
function singleNicNode(name: string): NodeNetworkStateKind {
  return nnsFor(
    name,
    [
      { name: 'ens3', type: 'ethernet', state: 'up', controller: 'br-ex' },
      { name: 'br-ex', type: 'ovs-bridge', state: 'up', bridge: { port: [{ name: 'ens3' }, { name: 'br-ex' }] } },
      { name: 'br-ex', type: 'ovs-interface', state: 'up', controller: 'br-ex' },
      { name: 'ens4', type: 'ethernet', state: 'up' },
    ],
    { defaultVia: 'br-ex' },
  );
}

describe('portBlocks', () => {
  const nns = [vlanBrExNode('w1'), vlanBrExNode('w2')];

  it('does not block a free NIC (DHCP enabled without a lease, link-local only)', () => {
    expect(portBlocks(nns, 'ens4', ['w1', 'w2'])).toEqual([]);
  });

  it('blocks a bond member entirely, even for a VLAN interface', () => {
    const blocks = portBlocks(nns, 'eth1', ['w1', 'w2']);
    expect(blocks.map((b) => b.reason)).toContain('bond-member');
    expect(blocks.find((b) => b.reason === 'bond-member')).toMatchObject({ vlanOk: false, nodes: ['w1', 'w2'] });
    expect(portBlockIssues(blocks, true).length).toBeGreaterThan(0);
  });

  it('blocks bridging the whole br-ex NIC but allows a VLAN interface on it', () => {
    const blocks = portBlocks(nns, 'bond0', ['w1', 'w2']);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({ reason: 'br-ex', vlanOk: true });
    expect(portBlockIssues(blocks, false)).toHaveLength(1);
    expect(portBlockIssues(blocks, true)).toEqual([]);
  });

  it('reports a NIC that is a port of br-ex once, as br-ex', () => {
    const blocks = portBlocks([singleNicNode('sno')], 'ens3', ['sno']);
    expect(blocks.map((b) => b.reason)).toEqual(['br-ex']);
    expect(portBlocks([singleNicNode('sno')], 'ens4', ['sno'])).toEqual([]);
  });

  it('blocks the whole NIC when it is already a port of another bridge', () => {
    const blocks = portBlocks(nns, 'ens6', ['w1']);
    expect(blocks).toEqual([expect.objectContaining({ reason: 'enslaved', vlanOk: true, nodes: ['w1'] })]);
    expect(blocks[0].message.values?.detail).toBe('br7');
  });

  it('only warns about a NIC with an IP address', () => {
    expect(portBlocks(nns, 'ens5', ['w1', 'w2'])).toEqual([]);
    const warning = portAddressWarning(nns, 'ens5', ['w1', 'w2']);
    expect(warning?.key).toContain('goes away once the NIC joins the bridge');
    expect(warning?.values).toMatchObject({ port: 'ens5', addresses: '192.0.2.5', nodes: 'w1, w2' });
    expect(portAddressWarning(nns, 'ens4', ['w1', 'w2'])).toBeUndefined();
  });

  it('blocks the whole NIC that holds the primary default route, not a secondary one', () => {
    const ifaces: NmstateInterfaceStatus[] = [
      { name: 'eth1', type: 'ethernet', state: 'up' },
      { name: 'eth2', type: 'ethernet', state: 'up' },
    ];
    const node = nnsFor('w9', ifaces, { defaultRoutes: [['eth2', 425], ['eth1', 100]] });
    expect(portBlocks([node], 'eth1', ['w9'])).toEqual([expect.objectContaining({ reason: 'default-route', vlanOk: true })]);
    expect(portBlocks([node], 'eth2', ['w9'])).toEqual([]);
  });

  it('does not block a NIC with a secondary default route next to br-ex', () => {
    const node = vlanBrExNode('w1');
    node.status!.currentState!.routes!.running!.push({ destination: '0.0.0.0/0', 'next-hop-interface': 'ens5', metric: 500 });
    expect(portBlocks([node], 'ens5', ['w1'])).toEqual([]);
  });

  it('only looks at the targeted nodes', () => {
    const mixed = [vlanBrExNode('w1'), nnsFor('w3', [{ name: 'ens6', type: 'ethernet', state: 'up' }])];
    expect(portBlocks(mixed, 'ens6', ['w3'])).toEqual([]);
    expect(portBlocks(mixed, 'ens6', ['w1', 'w3'])[0].nodes).toEqual(['w1']);
  });
});

/* ---- M-NET-5: OVN localnet names ---- */

describe('validateOvnMappings', () => {
  const ovs = (...names: string[]): NmstateInterfaceStatus[] => names.map((name) => ({ name, type: 'ovs-bridge', state: 'up' }));
  const nns = [
    nnsFor('w1', ovs('br-ex', 'ovs-br1'), {
      mappings: [{ localnet: 'physnet', bridge: 'br-ex' }, { localnet: 'vmnet', bridge: 'ovs-br1' }, { localnet: 'stale', bridge: 'gone' }],
    }),
    nnsFor('w2', ovs('br-ex', 'ovs-br2'), { mappings: [{ localnet: 'physnet', bridge: 'br-ex' }, { localnet: 'oldnet', bridge: 'ovs-br2' }] }),
    nnsFor('w3', ovs('ovs-br9'), { mappings: [{ localnet: 'elsewhere', bridge: 'ovs-br9' }] }),
  ];
  const check = (localnet: string, bridgeName = 'ovs-br2', nodeNames = ['w1', 'w2']) =>
    validateOvnMappings({ mappings: [{ localnet, bridge: bridgeName }], bridgeName, nnsList: nns, nodeNames });

  it('accepts a new localnet name', () => {
    expect(check('tenant-a_1.x')).toEqual([]);
    expect(check('  tenant-a  ')).toEqual([]);
  });

  it('requires at least one localnet', () => {
    expect(check('   ')).toHaveLength(1);
  });

  it('rejects names outside [A-Za-z0-9_.-]', () => {
    for (const bad of ['vm net', 'a:b', 'a,b', 'nét']) {
      const issues = check(bad);
      expect(issues).toHaveLength(1);
      expect(issues[0].key).toContain('can only use letters');
    }
  });

  it('rejects physnet, the OVN-Kubernetes default network', () => {
    const issues = check('physnet');
    expect(issues).toHaveLength(1);
    expect(issues[0].key).toContain('reserved');
  });

  it('rejects a localnet already mapped to another bridge on the targeted nodes', () => {
    const issues = check('vmnet');
    expect(issues).toHaveLength(1);
    expect(issues[0].values).toMatchObject({ localnet: 'vmnet', bridges: 'ovs-br1', nodes: 'w1' });
  });

  it('allows a localnet already mapped to this same bridge (an update)', () => {
    expect(check('oldnet', 'ovs-br2')).toEqual([]);
  });

  it('allows a localnet whose mapped bridge no longer exists on the node', () => {
    expect(check('stale')).toEqual([]);
  });

  it('rejects physnet even when br-ex is not reported', () => {
    expect(validateOvnMappings({ mappings: [{ localnet: 'physnet', bridge: 'x' }], bridgeName: 'x', nnsList: [], nodeNames: [] })).toHaveLength(1);
  });

  it('ignores mappings on nodes that are not targeted', () => {
    expect(check('elsewhere')).toEqual([]);
    expect(check('elsewhere', 'ovs-br2', ['w3'])).toHaveLength(1);
  });

  it('writes trimmed localnet names', () => {
    const desired = buildBridgeDesiredState({
      bridgeName: 'ovs-br3',
      bridgeType: 'ovs-bridge',
      portName: 'ens4',
      bridgeOptions: {},
      ovnBridgeMappings: [{ localnet: ' tenant ', bridge: 'ovs-br3' }],
      ipv4: { mode: 'none' },
      nodeSelector: {},
      policyName: 'p',
    });
    expect(desired.ovn).toEqual({ 'bridge-mappings': [{ localnet: 'tenant', bridge: 'ovs-br3', state: 'present' }] });
  });
});

/* ---- M-NET-6a: Remove takes away what the tool created ---- */

describe('planBridgeRemoval cleanup', () => {
  const nodes = [node('w1'), node('w2')];

  /** A policy as buildBridgeNncp writes it. */
  function toolPolicy(name: string, opts: { bridge: string; port: string; vlan?: number; ovs?: string[]; host?: string }): NncpKind {
    const built = buildBridgeNncp({
      bridgeName: opts.bridge,
      bridgeType: opts.ovs ? 'ovs-bridge' : 'linux-bridge',
      portName: opts.port,
      vlanTag: opts.vlan,
      vlanBaseIface: opts.vlan ? opts.port : undefined,
      bridgeOptions: {},
      ovnBridgeMappings: opts.ovs?.map((localnet) => ({ localnet, bridge: opts.bridge })),
      ipv4: { mode: 'none' },
      nodeSelector: opts.host ? { 'kubernetes.io/hostname': opts.host } : { 'node-role.kubernetes.io/worker': '' },
      policyName: name,
    });
    return built as unknown as NncpKind;
  }

  function liveNode(name: string, bridge: string, type: 'linux-bridge' | 'ovs-bridge', port: string, extra: NmstateInterfaceStatus[] = [], mappings?: Array<{ localnet: string; bridge: string }>) {
    return nnsFor(
      name,
      [
        { name: 'ens4', type: 'ethernet', state: 'up' },
        { name: port, type: 'vlan', state: 'up', vlan: { 'base-iface': 'ens4', id: 100 }, controller: bridge },
        { name: bridge, type, state: 'up', bridge: { port: [{ name: port }] } },
        ...extra,
      ],
      { mappings },
    );
  }

  const plan = (item: BridgeInventoryItem, nncps: NncpKind[], nnsList: NodeNetworkStateKind[], nads: NadLite[] = []) =>
    planBridgeRemoval({ item, selectedGroups: [], nodes, nnsList, nncps, scopeNodeNames: ['w1', 'w2'], nads });

  it('removes the VLAN interface the tool created for a Linux bridge', () => {
    const policy = toolPolicy('br1-worker', { bridge: 'br1', port: 'ens4', vlan: 100 });
    const nns = ['w1', 'w2'].map((n) => liveNode(n, 'br1', 'linux-bridge', 'ens4.100'));
    const result = plan(inventoryItem('br1'), [policy], nns);
    expect(result.issues).toEqual([]);
    expect(result.cleanupInterfaces).toEqual(['ens4.100']);
    expect(result.patchDesiredStates['br1-worker']).toEqual({
      interfaces: [
        { name: 'br1', type: 'linux-bridge', state: 'absent' },
        { name: 'ens4.100', type: 'vlan', state: 'absent' },
      ],
    });
  });

  it('removes the OVN bridge mapping the tool created for an OVS bridge', () => {
    const policy = toolPolicy('ovs-br1-worker', { bridge: 'ovs-br1', port: 'ens4', vlan: 100, ovs: ['tenant'] });
    const mappings = [{ localnet: 'physnet', bridge: 'br-ex' }, { localnet: 'tenant', bridge: 'ovs-br1' }];
    const nns = ['w1', 'w2'].map((n) => liveNode(n, 'ovs-br1', 'ovs-bridge', 'ens4.100', [], mappings));
    const result = plan(inventoryItem('ovs-br1', 'ovs-bridge'), [policy], nns);
    expect(result.cleanupLocalnets).toEqual(['tenant']);
    expect(result.patchDesiredStates['ovs-br1-worker']).toMatchObject({
      ovn: { 'bridge-mappings': [{ localnet: 'tenant', state: 'absent' }] },
    });
  });

  it('only sets the bridge absent when the bridge has no tool policy', () => {
    const nns = ['w1', 'w2'].map((n) => liveNode(n, 'br5', 'linux-bridge', 'ens4.100', [], [{ localnet: 'x', bridge: 'br5' }]));
    const result = plan({ ...inventoryItem('br5'), managedByTool: false }, [], nns);
    expect(result.cleanupInterfaces).toEqual([]);
    expect(result.cleanupLocalnets).toEqual([]);
    expect(result.createPolicies[0].spec.desiredState).toEqual({
      interfaces: [{ name: 'br5', type: 'linux-bridge', state: 'absent' }],
    });
  });

  it('keeps a VLAN interface that another policy or a NAD also uses', () => {
    const policy = toolPolicy('br1-worker', { bridge: 'br1', port: 'ens4', vlan: 100 });
    const nns = ['w1', 'w2'].map((n) => liveNode(n, 'br1', 'linux-bridge', 'ens4.100'));
    const other: NncpKind = {
      metadata: { name: 'someone-else' },
      spec: { desiredState: { interfaces: [{ name: 'ens4.100', type: 'vlan', state: 'up' }] } },
    };
    const byPolicy = plan(inventoryItem('br1'), [policy, other], nns);
    expect(byPolicy.cleanupInterfaces).toEqual([]);
    expect(byPolicy.warnings[0].values).toMatchObject({ name: 'ens4.100', users: 'someone-else' });

    const nad: NadLite = {
      metadata: { name: 'mv', namespace: 'apps' },
      spec: { config: JSON.stringify({ type: 'macvlan', master: 'ens4.100' }) },
    };
    const byNad = plan(inventoryItem('br1'), [policy], nns, [nad]);
    expect(byNad.cleanupInterfaces).toEqual([]);
    expect(byNad.warnings[0].values).toMatchObject({ users: 'apps/mv' });
    expect(byNad.patchDesiredStates['br1-worker']).toEqual({ interfaces: [{ name: 'br1', type: 'linux-bridge', state: 'absent' }] });
  });

  it('keeps an OVN mapping that now points to another bridge', () => {
    const policy = toolPolicy('ovs-br1-worker', { bridge: 'ovs-br1', port: 'ens4', vlan: 100, ovs: ['tenant'] });
    const nns = ['w1', 'w2'].map((n) => liveNode(n, 'ovs-br1', 'ovs-bridge', 'ens4.100', [], [{ localnet: 'tenant', bridge: 'ovs-br2' }]));
    const result = plan(inventoryItem('ovs-br1', 'ovs-bridge'), [policy], nns);
    expect(result.cleanupLocalnets).toEqual([]);
    expect(result.warnings.map((w) => w.values?.localnet)).toEqual(['tenant']);
  });

  it('does not count a policy for other nodes as a user of the VLAN interface', () => {
    const p1 = toolPolicy('br1-w1', { bridge: 'br1', port: 'ens4', vlan: 100, host: 'w1' });
    const elsewhere = toolPolicy('br1-w3', { bridge: 'br1', port: 'ens4', vlan: 100, host: 'w3' });
    const nns = [liveNode('w1', 'br1', 'linux-bridge', 'ens4.100')];
    const result = planBridgeRemoval({
      item: inventoryItem('br1'),
      selectedGroups: [],
      nodes: [...nodes, node('w3')],
      nnsList: nns,
      nncps: [p1, elsewhere],
      scopeNodeNames: ['w1'],
    });
    expect(result.patchPolicyNames).toEqual(['br1-w1']);
    expect(result.cleanupInterfaces).toEqual(['ens4.100']);
    expect(result.warnings).toEqual([]);
  });

  it('cleans up per policy when the same bridge name has different ports on different nodes', () => {
    const p1 = toolPolicy('br1-w1', { bridge: 'br1', port: 'ens4', vlan: 100, host: 'w1' });
    const p2 = toolPolicy('br1-w2', { bridge: 'br1', port: 'ens4', vlan: 200, host: 'w2' });
    const nns = [liveNode('w1', 'br1', 'linux-bridge', 'ens4.100'), liveNode('w2', 'br1', 'linux-bridge', 'ens4.200')];
    const result = plan(inventoryItem('br1'), [p1, p2], nns);
    expect(result.patchDesiredStates['br1-w1']).toMatchObject({ interfaces: [{ name: 'br1' }, { name: 'ens4.100' }] });
    expect(result.patchDesiredStates['br1-w2']).toMatchObject({ interfaces: [{ name: 'br1' }, { name: 'ens4.200' }] });
    expect((result.patchDesiredStates['br1-w1'].interfaces as unknown[]).length).toBe(2);
  });

  it('never sets physnet absent, even when an older policy mapped it (review 8)', () => {
    const policy = toolPolicy('ovs-br1-worker', { bridge: 'ovs-br1', port: 'ens4', vlan: 100, ovs: ['physnet', 'tenant'] });
    const mappings = [{ localnet: 'physnet', bridge: 'ovs-br1' }, { localnet: 'tenant', bridge: 'ovs-br1' }];
    const nns = ['w1', 'w2'].map((n) => liveNode(n, 'ovs-br1', 'ovs-bridge', 'ens4.100', [], mappings));
    const result = plan(inventoryItem('ovs-br1', 'ovs-bridge'), [policy], nns);
    expect(result.cleanupLocalnets).toEqual(['tenant']);
    expect(result.patchDesiredStates['ovs-br1-worker'].ovn).toEqual({ 'bridge-mappings': [{ localnet: 'tenant', state: 'absent' }] });
    expect(result.warnings).toContainEqual({ key: 'OVN mapping {{localnet}} stays: it is the cluster default network.', values: { localnet: 'physnet' } });
    expect(buildAbsentBridgeDesiredState({ bridgeName: 'x', bridgeType: 'ovs-bridge', localnets: ['physnet', ' physnet '] })).toEqual({
      interfaces: [{ name: 'x', type: 'ovs-bridge', state: 'absent' }],
    });
  });
});

/* ---- review 2: bridge names clash with any interface ---- */

describe('bridge names', () => {
  it('refuses names OpenShift networking owns', () => {
    for (const name of ['lo', 'br-ex', 'br-int', 'ovn-k8s-mp0', 'genev_sys_6081']) {
      expect(validateBridgeName(name)).toEqual({ key: 'Bridge name {{name}} is reserved for OpenShift networking', values: { name } });
    }
    expect(validateBridgeName('br1')).toBeUndefined();
  });

  it('counts every interface on the targeted nodes as taken, not only bridges', () => {
    const nns = [vlanBrExNode('w1')];
    const used = collectUsedBridgeNames(nns, [], [node('w1')], ['w1']);
    for (const name of ['bond0', 'eth1', 'ens4', 'bond0.10', 'br7', 'br-ex']) expect(used.has(name)).toBe(true);
    expect(collectUsedBridgeNames(nns, [], [node('w1')], []).size).toBe(0);
    expect(suggestBridgeName(used, 'linux-bridge')).toBe('br1');
  });

  it('counts interfaces in policies for the targeted nodes', () => {
    const nncp: NncpKind = {
      metadata: { name: 'p' },
      spec: { nodeSelector: { 'kubernetes.io/hostname': 'w1' }, desiredState: { interfaces: [{ name: 'bond3', type: 'bond' }] } },
    };
    expect(collectUsedBridgeNames([], [nncp], [node('w1'), node('w2')], ['w1']).has('bond3')).toBe(true);
    expect(collectUsedBridgeNames([], [nncp], [node('w1'), node('w2')], ['w2']).has('bond3')).toBe(false);
  });
});

/* ---- review 3: OVS bond members ---- */

describe('OVS bond members', () => {
  /** Another OVS bridge with an OVS bond of ens5 + ens6 (members report the bridge as controller). */
  const ovsBondNode = (name: string) =>
    nnsFor(
      name,
      [
        ...vlanBrExNode(name).status!.currentState!.interfaces!.filter((i) => !['ens5', 'ens6', 'br7'].includes(i.name || '')),
        { name: 'ens5', type: 'ethernet', state: 'up', controller: 'br-ovs1' },
        { name: 'ens6', type: 'ethernet', state: 'up', controller: 'br-ovs1' },
        { name: 'br-ovs1', type: 'ovs-bridge', state: 'up', bridge: { port: [{ name: 'ovsbond1', 'link-aggregation': { mode: 'balance-slb', port: [{ name: 'ens5' }, { name: 'ens6' }] } }] } },
      ],
      { defaultVia: 'br-ex' },
    );

  it('blocks an OVS bond member entirely, even for a VLAN interface', () => {
    const blocks = portBlocks([ovsBondNode('w1')], 'ens5', ['w1']);
    expect(blocks).toEqual([expect.objectContaining({ reason: 'ovs-bond-member', vlanOk: false, nodes: ['w1'] })]);
    expect(blocks[0].message.values?.detail).toBe('ovsbond1');
    expect(portBlockIssues(blocks, true)).toHaveLength(1);
  });

  it('blocks the members of an OVS bond under br-ex, also without a controller on them', () => {
    const node = nnsFor(
      'w1',
      [
        { name: 'br-ex', type: 'ovs-bridge', state: 'up', bridge: { port: [{ name: 'br-ex' }, { name: 'ovsbond0', 'link-aggregation': { port: [{ name: 'ens3' }, { name: 'ens4' }] } }] } },
        { name: 'br-ex', type: 'ovs-interface', state: 'up' },
        { name: 'ens3', type: 'ethernet', state: 'up' },
        { name: 'ens4', type: 'ethernet', state: 'up' },
        { name: 'ens5', type: 'ethernet', state: 'up' },
      ],
      { defaultVia: 'br-ex' },
    );
    const blocks = portBlocksForNics([node], ['ens3', 'ens4', 'ens5'], ['w1']);
    expect(blocks.get('ens3')?.map((b) => b.reason)).toEqual(['ovs-bond-member', 'br-ex']);
    expect(blocks.get('ens4')?.map((b) => b.reason)).toEqual(['ovs-bond-member', 'br-ex']);
    expect(portBlockIssues(blocks.get('ens3') || [], true)).toHaveLength(1);
    expect(blocks.has('ens5')).toBe(false);
  });
});

/* ---- review 4: default routes of both families, br-ex aware ---- */

describe('primary default route on a whole NIC', () => {
  const v6 = (iface: string, metric: number) => ({ destination: '::/0', 'next-hop-interface': iface, metric, 'table-id': 254 });

  it('blocks a NIC holding the primary IPv6 default route on a dual-stack node', () => {
    const node = vlanBrExNode('w1');
    node.status!.currentState!.routes!.running!.push(v6('br-ex', 48), v6('ens5', 10));
    expect(portBlocks([node], 'ens5', ['w1'])).toEqual([expect.objectContaining({ reason: 'default-route', vlanOk: true })]);
  });

  it('ignores an IPv6 router advertisement on a spare NIC of an IPv4 cluster', () => {
    const node = vlanBrExNode('w1');
    node.status!.currentState!.routes!.running!.push(v6('ens5', 10));
    expect(portBlocks([node], 'ens5', ['w1'])).toEqual([]);
  });

  it('falls back to configured routes when no default route is running', () => {
    const node = nnsFor('w9', [{ name: 'eth1', type: 'ethernet', state: 'up' }]);
    node.status!.currentState!.routes = { running: [], config: [{ destination: '0.0.0.0/0', 'next-hop-interface': 'eth1', metric: 100 }] };
    expect(portBlocks([node], 'eth1', ['w9'])).toEqual([expect.objectContaining({ reason: 'default-route' })]);
  });
});

/* ---- review 9: pools with matchExpressions ---- */

describe('pools with matchExpressions', () => {
  const INFRA = 'node-role.kubernetes.io/infra';
  const nodes: NodeKindLite[] = [node('w1'), { metadata: { name: 'w2', labels: { ...node('w2').metadata.labels, [INFRA]: '' } } }];
  const nns = [vlanBrExNode('w1'), vlanBrExNode('w2')];
  const groupsOf = (mcps: MachineConfigPoolKind[]) =>
    buildMcpNicGroups(mcps, nodes, physicalNicsFromNns(nns, nodes), new Set(['w1', 'w2']));
  const appPool: MachineConfigPoolKind = {
    metadata: { name: 'app' },
    spec: { nodeSelector: { matchLabels: { 'node-role.kubernetes.io/worker': '' }, matchExpressions: [{ key: INFRA, operator: 'DoesNotExist' }] } },
  };
  const workerPool: MachineConfigPoolKind = {
    metadata: { name: 'worker' },
    spec: { nodeSelector: { matchLabels: { 'node-role.kubernetes.io/worker': '' } } },
  };

  it('targets such a pool node by node, never with its labels alone, and says so', () => {
    const groups = groupsOf([appPool]);
    expect(groups[0]).toMatchObject({ nodeNames: ['w1'], selectorHasExpressions: true });
    expect(planNncpTargets(groups)).toEqual({
      mode: 'per-node',
      targets: [{ nodeSelector: { 'kubernetes.io/hostname': 'w1' }, nodeNames: ['w1'] }],
    });
    expect(matchExpressionsWarning(groups)?.values).toEqual({ pools: 'app' });
  });

  it('keeps one policy for a label-only pool, without the warning', () => {
    const groups = groupsOf([workerPool]);
    expect(planNncpTargets(groups).mode).toBe('mcp');
    expect(matchExpressionsWarning(groups)).toBeUndefined();
  });

  it('removes a bridge without a tool policy node by node on such a pool', () => {
    const live = ['w1', 'w2'].map((n) => nnsFor(n, [{ name: 'br9', type: 'linux-bridge', state: 'up', bridge: { port: [{ name: 'ens5' }] } }]));
    const result = planBridgeRemoval({
      item: { ...inventoryItem('br9'), managedByTool: false },
      selectedGroups: groupsOf([appPool]),
      nodes,
      nnsList: live,
      nncps: [],
      scopeNodeNames: ['w1'],
    });
    expect(result.createPolicies.map((p) => p.spec.nodeSelector)).toEqual([{ 'kubernetes.io/hostname': 'w1' }]);
  });
});

/* ---- review 10: per-node facts computed once ---- */

describe('portUses', () => {
  const nns = (name: string) =>
    nnsFor(name, [
      { name: 'br-ex', type: 'ovs-bridge', state: 'up', bridge: { port: [{ name: 'eth0' }] } },
      { name: 'eth0', type: 'ethernet', state: 'up', controller: 'br-ex' },
      { name: 'eth2', type: 'ethernet', state: 'up' },
      { name: 'eth2.300', type: 'vlan', state: 'up', vlan: { 'base-iface': 'eth2' } },
      { name: 'eth3', type: 'ethernet', state: 'up' },
    ]);
  const nads: NadLite[] = [
    { metadata: { name: 'public', namespace: 'storage' }, spec: { config: JSON.stringify({ type: 'macvlan', master: 'eth2.300' }) } },
  ];

  it('reports br-ex, VLAN and NAD users for several ports per node, sorted by node', () => {
    expect(portUses([nns('w2'), nns('w1')], ['eth0', 'eth2', 'eth3'], ['w1', 'w2'], nadsByHostInterface(nads))).toEqual([
      { node: 'w1', vlanChildren: [], carriesBrEx: true, nads: [] },
      { node: 'w1', vlanChildren: ['eth2.300'], carriesBrEx: false, nads: ['storage/public'] },
      { node: 'w2', vlanChildren: [], carriesBrEx: true, nads: [] },
      { node: 'w2', vlanChildren: ['eth2.300'], carriesBrEx: false, nads: ['storage/public'] },
    ]);
    expect(portUses([nns('w1')], [''], ['w1'], new Map())).toEqual([]);
  });

  it('removal parses each NAD once, not once per port and node', () => {
    const bridged = (name: string) =>
      nnsFor(name, [
        { name: 'br1', type: 'linux-bridge', state: 'up', bridge: { port: [{ name: 'eth2' }, { name: 'eth3' }] } },
        { name: 'eth2', type: 'ethernet', state: 'up', controller: 'br1' },
        { name: 'eth3', type: 'ethernet', state: 'up', controller: 'br1' },
      ]);
    const parse = vi.spyOn(JSON, 'parse');
    try {
      planBridgeRemoval({ item: inventoryItem('br1'), selectedGroups: [], nodes: [node('w1'), node('w2')], nnsList: [bridged('w1'), bridged('w2')], nncps: [], scopeNodeNames: ['w1', 'w2'], nads });
      expect(parse.mock.calls.filter(([text]) => text === nads[0].spec?.config)).toHaveLength(1);
    } finally {
      parse.mockRestore();
    }
  });
});

describe('portBlocksForNics', () => {
  it('gives the same answer as portBlocks for each NIC', () => {
    const nns = [vlanBrExNode('w1'), vlanBrExNode('w2')];
    const names = ['eth1', 'eth2', 'bond0', 'ens4', 'ens5', 'ens6'];
    const all = portBlocksForNics(nns, names, ['w1', 'w2']);
    for (const name of names) expect(all.get(name) || []).toEqual(portBlocks(nns, name, ['w1', 'w2']));
  });
});

/* ---- valid layouts ---- */

describe('valid layouts keep working', () => {
  const nns = [vlanBrExNode('w1'), vlanBrExNode('w2')];

  it('bridge a VLAN on bond0 (br-ex runs on bond0.10)', () => {
    const blocks = portBlocks(nns, 'bond0', ['w1', 'w2']);
    expect(blocks.map((b) => b.reason)).toEqual(['br-ex']);
    expect(portBlockIssues(blocks, true)).toEqual([]);
    expect(portBlockIssues(blocks, false)).toHaveLength(1);
    const desired = buildBridgeDesiredState({
      bridgeName: 'br1',
      bridgeType: 'linux-bridge',
      portName: 'bond0',
      vlanTag: 200,
      vlanBaseIface: 'bond0',
      bridgeOptions: {},
      ipv4: { mode: 'none' },
      nodeSelector: {},
      policyName: 'p',
    });
    expect(desired.interfaces).toEqual([
      expect.objectContaining({ name: 'bond0.200', type: 'vlan', vlan: { 'base-iface': 'bond0', id: 200 } }),
      expect.objectContaining({ name: 'br1', type: 'linux-bridge', bridge: expect.objectContaining({ port: [{ name: 'bond0.200' }] }) }),
    ]);
  });

  it('spare NIC with a DHCP lease: a warning, not a block', () => {
    const node = vlanBrExNode('w1');
    const ens4 = node.status!.currentState!.interfaces!.find((i) => i.name === 'ens4')!;
    ens4.ipv4 = { enabled: true, dhcp: true, address: [{ ip: '198.51.100.9', 'prefix-length': 24 }] };
    node.status!.currentState!.routes!.running!.push({ destination: '0.0.0.0/0', 'next-hop-interface': 'ens4', metric: 101, 'table-id': 254 });
    expect(portBlocks([node], 'ens4', ['w1'])).toEqual([]);
    expect(portAddressWarning([node], 'ens4', ['w1'])?.values).toMatchObject({ port: 'ens4', addresses: '198.51.100.9' });
  });

  it('br-ex on a VLAN on bond0: its members are blocked, even for a VLAN interface', () => {
    for (const member of ['eth1', 'eth2']) {
      const blocks = portBlocks(nns, member, ['w1', 'w2']);
      expect(blocks[0]).toMatchObject({ reason: 'bond-member', vlanOk: false });
      expect(portBlockIssues(blocks, true).length).toBeGreaterThan(0);
    }
    expect(portBlocks(nns, 'ens4', ['w1', 'w2'])).toEqual([]);
  });
});

describe('isMissingCrdError', () => {
  it('treats the console SDK\'s "Model does not exist" as a missing CRD (NMState not installed)', () => {
    expect(isMissingCrdError(new Error('Model does not exist'))).toBe(true);
    expect(isMissingCrdError({ json: { code: 404 } })).toBe(true);
    expect(isMissingCrdError({ json: { code: 403, message: 'forbidden' } })).toBe(false);
  });
});

describe('jumboSupport', () => {
  it('treats any port MTU above 1500 as jumbo-capable, not only 9000', () => {
    expect(jumboSupport(undefined)).toBe('unknown');
    expect(jumboSupport(1500)).toBe('none');
    expect(jumboSupport(8900)).toBe('partial');
    expect(jumboSupport(1600)).toBe('partial');
    expect(jumboSupport(9000)).toBe('full');
  });
});

describe('removePlanChanged', () => {
  const base: BridgeRemovePlan = {
    bridgeName: 'br1',
    desiredState: {},
    targetNodeNames: ['w1'],
    patchPolicyNames: ['br1-policy'],
    createPolicies: [],
    deletePolicyNames: ['br1-policy'],
    skipApply: false,
    issues: [],
    warnings: [],
    sharedPorts: [],
    patchDesiredStates: {},
    cleanupInterfaces: ['eno2.100'],
    cleanupLocalnets: [],
  };

  it('is unchanged for the same plan, in any order', () => {
    expect(removePlanChanged(base, { ...base })).toBe(false);
    const two = { ...base, cleanupInterfaces: ['a.1', 'b.2'] };
    expect(removePlanChanged(two, { ...two, cleanupInterfaces: ['b.2', 'a.1'] })).toBe(false);
  });

  it('asks again when a shared NIC appears, so consent is never skipped', () => {
    const shared = { ...base, sharedPorts: [{ node: 'w1', vlanChildren: ['eno2.200'], carriesBrEx: false, nads: [] }] };
    expect(removePlanChanged(base, shared)).toBe(true);
  });

  it('asks again when what is removed or which policies change differs', () => {
    expect(removePlanChanged(base, { ...base, cleanupInterfaces: [] })).toBe(true);
    expect(removePlanChanged(base, { ...base, deletePolicyNames: [] })).toBe(true);
    expect(removePlanChanged(base, { ...base, skipApply: true })).toBe(true);
    expect(removePlanChanged(null, base)).toBe(true);
  });
});

describe('nmstateStatus', () => {
  const modelMissing = new Error('Model does not exist');

  it('offers the install only when the CRD is missing (or not known to exist)', () => {
    expect(nmstateStatus(undefined, true, false)).toBe('absent');
    expect(nmstateStatus(modelMissing, true, false)).toBe('absent');
    expect(nmstateStatus(modelMissing, false, false)).toBe('absent');
    expect(nmstateStatus({ json: { code: 404 } }, false, false)).toBe('absent');
  });

  it('asks for a console reload when the CRD exists but the console has no model yet', () => {
    expect(nmstateStatus(modelMissing, false, true)).toBe('reload');
  });

  it('is ok otherwise', () => {
    expect(nmstateStatus(undefined, false, true)).toBe('ok');
    expect(nmstateStatus({ json: { code: 403, message: 'forbidden' } }, false, true)).toBe('ok');
  });
});
