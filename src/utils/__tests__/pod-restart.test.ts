import { describe, expect, it, vi } from 'vitest';

// The console SDK only works inside the console; podsOnNads does not need it.
vi.mock('@openshift-console/dynamic-plugin-sdk', () => ({}));

import { PodKind, podsOnNads } from '../pod-restart';

function pod(name: string, nodeName: string, networks: string[], extra: Partial<PodKind['metadata']> = {}): PodKind {
  return {
    metadata: {
      name,
      namespace: 'openshift-storage',
      labels: { app: name.replace(/-[a-z0-9]+$/, '') },
      annotations: { 'k8s.v1.cni.cncf.io/network-status': JSON.stringify(networks.map((n) => ({ name: n }))) },
      ownerReferences: [{ apiVersion: 'apps/v1', kind: 'ReplicaSet', name: `${name}-rs`, uid: `${name}-uid` }],
      ...extra,
    },
    spec: { nodeName },
    status: { phase: 'Running' },
  };
}

describe('podsOnNads (M-NET-6b)', () => {
  const pods = [
    pod('rook-ceph-osd-a', 'w1', ['openshift-storage/public']),
    pod('rook-ceph-mon-b', 'w2', ['openshift-storage/public']),
    pod('rook-ceph-osd-c', 'w3', ['openshift-storage/public']),
    pod('app-d', 'w1', ['apps/other']),
  ];

  it('returns only pods on the reconfigured nodes', () => {
    const found = podsOnNads(pods, ['openshift-storage/public'], ['w1', 'w2']);
    expect(found.map((p) => p.name)).toEqual(['rook-ceph-mon-b', 'rook-ceph-osd-a']);
  });

  it('returns nothing without reconfigured nodes', () => {
    expect(podsOnNads(pods, ['openshift-storage/public'], [])).toEqual([]);
  });

  it('skips pods that are not running or already terminating', () => {
    const pending = { ...pod('rook-ceph-osd-e', 'w1', ['openshift-storage/public']), status: { phase: 'Pending' } };
    const leaving = pod('rook-ceph-osd-f', 'w1', ['openshift-storage/public'], { deletionTimestamp: '2000-01-01T00:00:00Z' });
    expect(podsOnNads([pending, leaving], ['openshift-storage/public'], ['w1'])).toEqual([]);
  });
});
