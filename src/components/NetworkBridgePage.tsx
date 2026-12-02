import {
  K8sResourceCommon,
  DocumentTitle,
  ListPageHeader,
  k8sCreate,
  k8sDelete,
  k8sGet,
  k8sUpdate,
  useK8sWatchResource,
} from '@openshift-console/dynamic-plugin-sdk';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom-v5-compat';
import {
  ActionGroup,
  Alert,
  Breadcrumb,
  BreadcrumbItem,
  Bullseye,
  Button,
  Card,
  CardBody,
  CardTitle,
  Checkbox,
  CodeBlock,
  CodeBlockCode,
  DescriptionList,
  DescriptionListDescription,
  DescriptionListGroup,
  DescriptionListTerm,
  EmptyState,
  EmptyStateBody,
  Form,
  FormGroup,
  FormHelperText,
  HelperText,
  HelperTextItem,
  Label,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  NumberInput,
  PageSection,
  Radio,
  Spinner,
  Stack,
  StackItem,
  TextInput,
  Title,
  ToggleGroup,
  ToggleGroupItem,
  Tooltip,
} from '@patternfly/react-core';
import { Table, Thead, Tr, Th, Tbody, Td } from '@patternfly/react-table';
import { NetworkIcon, ExclamationCircleIcon, PlusCircleIcon, MinusCircleIcon } from '@patternfly/react-icons';
import React, { FC, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  MachineConfigPoolModel,
  NodeModel,
  NodeNetworkStateModel,
  NodeNetworkConfigurationPolicyModel,
  NodeNetworkConfigurationEnactmentModel,
  NetworkAttachmentDefinitionModel,
} from '../utils/k8s-resources';
import { AffectedPod, findPodsOnNads, restartPodsOneByOne } from '../utils/pod-restart';
import {
  NNCP_MAX_UNAVAILABLE,
  existingInterfaceNodes,
  portAddressWarning,
  portBlockIssues,
  portBlocks,
  portBlocksForNics,
  portUses,
  summarizePortUses,
  BridgeIpv4Config,
  BridgeInventoryItem,
  BridgeRemovePlan,
  BridgeType,
  BuildBridgeNncpOpts,
  Ipv4Mode,
  LayoutNic,
  MachineConfigPoolKind,
  McpNicGroup,
  NNCP_APPLY_POLL_MS,
  NNCP_APPLY_TIMEOUT_MS,
  NnceKind,
  NncpKind,
  NncpResource,
  NodeKindLite,
  NodeNetworkStateKind,
  OvnBridgeMapping,
  buildBridgeNncp,
  bridgeToolLabels,
  buildMcpNicGroups,
  canSelectMcpWith,
  collectUsedBridgeNames,
  formatSpeed,
  getK8sErrorMessage,
  isForbiddenError,
  isMissingCrdError,
  nmstateStatus,
  isControlPlaneMcp,
  layoutNicsForNodes,
  matchExpressionsWarning,
  jumboSupport,
  MTU_MAX,
  MTU_MIN,
  portMtuLimit,
  suggestMtu,
  validateMtu,
  listBridgeInventory,
  nnceProgressSummary,
  nncpApplyOutcome,
  nncpFailMessage,
  physicalNicsFromNns,
  planBridgeRemoval,
  removePlanChanged,
  planNncpTargets,
  sanitizeK8sName,
  sleep,
  suggestBridgeName,
  validateBridgeName,
  validateIpv4,
  validateOvnMappings,
  validateVlanId,
} from '../utils/network-bridge';
import {
  ConfigNetworkLite,
  OperatorNetworkLite,
  checkNodeAddresses,
  clusterRangesFrom,
  fillSequentialAddresses,
  isIpv4,
  perNodeTargets,
  selectTargetNodes,
} from '../utils/node-ipv4';
import { NadLite, nadsByHostInterface } from '../utils/node-net';
import { toYaml } from '../utils/yaml';
import dashboardLogger from '../utils/logger';
import CommunityDisclaimer from './CommunityDisclaimer';
import NmstateSetup, { useNmstateMissing } from './NmstateSetup';
import { CustomResourceDefinitionModel, NNS_CRD } from '../utils/nmstate-install';

import './network-bridge.css';

const LOG_ACTION = 'NETWORK_BRIDGE';

const nncpConsolePath = (name: string) =>
  `/k8s/cluster/nmstate.io~v1~NodeNetworkConfigurationPolicy/${encodeURIComponent(name)}`;

const NetworkBridgePage: FC = () => {
  const { t } = useTranslation('plugin__oct-network-bridge');
  const navigate = useNavigate();

  /* ---- watches ---- */
  const [nnsList, nnsLoaded, nnsError] = useK8sWatchResource<K8sResourceCommon[]>({
    groupVersionKind: {
      group: NodeNetworkStateModel.apiGroup,
      version: NodeNetworkStateModel.apiVersion,
      kind: NodeNetworkStateModel.kind,
    },
    isList: true,
    namespaced: false,
  });

  const [nodeList, nodesLoaded, nodesError] = useK8sWatchResource<K8sResourceCommon[]>({
    groupVersionKind: {
      group: '',
      version: NodeModel.apiVersion,
      kind: NodeModel.kind,
    },
    isList: true,
    namespaced: false,
  });

  const [mcpList, mcpsLoaded, mcpError] = useK8sWatchResource<K8sResourceCommon[]>({
    groupVersionKind: {
      group: MachineConfigPoolModel.apiGroup,
      version: MachineConfigPoolModel.apiVersion,
      kind: MachineConfigPoolModel.kind,
    },
    isList: true,
    namespaced: false,
  });

  const [nncpList, , nncpError] = useK8sWatchResource<K8sResourceCommon[]>({
    groupVersionKind: {
      group: NodeNetworkConfigurationPolicyModel.apiGroup,
      version: NodeNetworkConfigurationPolicyModel.apiVersion,
      kind: NodeNetworkConfigurationPolicyModel.kind,
    },
    isList: true,
    namespaced: false,
  });

  const [nnceList] = useK8sWatchResource<K8sResourceCommon[]>({
    groupVersionKind: {
      group: NodeNetworkConfigurationEnactmentModel.apiGroup,
      version: NodeNetworkConfigurationEnactmentModel.apiVersion,
      kind: NodeNetworkConfigurationEnactmentModel.kind,
    },
    isList: true,
    namespaced: false,
  });
  // NADs in all namespaces: macvlan/ipvlan networks on a NIC lose their pod
  // interfaces when that NIC is added to or removed from a bridge.
  const [nadList] = useK8sWatchResource<K8sResourceCommon[]>({
    groupVersionKind: {
      group: NetworkAttachmentDefinitionModel.apiGroup,
      version: NetworkAttachmentDefinitionModel.apiVersion,
      kind: NetworkAttachmentDefinitionModel.kind,
    },
    isList: true,
  });
  const nads = useMemo(() => ((nadList || []) as unknown as NadLite[]), [nadList]);
  const nadsByHost = useMemo(() => nadsByHostInterface(nads), [nads]);
  // The cluster's pod, service and OVN-Kubernetes ranges, for static addresses.
  // Unreadable: OVN-Kubernetes defaults, no pod/service network check.
  const [operatorNetwork] = useK8sWatchResource<K8sResourceCommon>({
    groupVersionKind: { group: 'operator.openshift.io', version: 'v1', kind: 'Network' },
    name: 'cluster',
  });
  const [configNetwork] = useK8sWatchResource<K8sResourceCommon>({
    groupVersionKind: { group: 'config.openshift.io', version: 'v1', kind: 'Network' },
    name: 'cluster',
  });
  const clusterRanges = useMemo(
    () =>
      clusterRangesFrom(
        operatorNetwork as unknown as OperatorNetworkLite,
        configNetwork as unknown as ConfigNetworkLite,
      ),
    [operatorNetwork, configNetwork],
  );

  /* ---- form state ---- */
  const [selectedMcpNames, setSelectedMcpNames] = useState<string[]>([]);
  const [selectedPort, setSelectedPort] = useState('');
  const [bridgeType, setBridgeType] = useState<BridgeType>('linux-bridge');
  const [bridgeName, setBridgeName] = useState('br1');
  const [bridgeNameManual, setBridgeNameManual] = useState(false);
  const [enableVlan, setEnableVlan] = useState(false);
  const [vlanId, setVlanId] = useState('');
  /** undefined: use the suggested MTU for the selected port. */
  const [mtuOverride, setMtuOverride] = useState<number | undefined>(undefined);
  const [stpEnabled, setStpEnabled] = useState(false);
  const [mcastSnooping, setMcastSnooping] = useState(true);
  const [allowExtraPatchPorts, setAllowExtraPatchPorts] = useState(true);
  const [ovnMappings, setOvnMappings] = useState<OvnBridgeMapping[]>([{ localnet: '', bridge: '' }]);
  const [ipv4Mode, setIpv4Mode] = useState<Ipv4Mode>('none');
  const [prefixLength, setPrefixLength] = useState('24');
  const [gateway, setGateway] = useState('');
  /** Nodes of the selected pools the user left out (new pool members start included). */
  const [excludedNodeNames, setExcludedNodeNames] = useState<string[]>([]);
  /** Static IPv4 address per node name. */
  const [nodeAddresses, setNodeAddresses] = useState<Record<string, string>>({});

  /* ---- action state ---- */
  const [creating, setCreating] = useState(false);
  const [createPhase, setCreatePhase] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ policyNames: string[]; bridgeName: string }>({
    policyNames: [],
    bridgeName: '',
  });
  const [removeTarget, setRemoveTarget] = useState<BridgeInventoryItem | null>(null);
  const [allowSharedPort, setAllowSharedPort] = useState(false);
  const [allowSharedRemove, setAllowSharedRemove] = useState(false);
  /** NADs whose pods lost their interfaces in the last whole-NIC change (offer restarts). */
  const [affectedNads, setAffectedNads] = useState<string[]>([]);
  /** Nodes that change reconfigured: only pods there lost their interfaces. */
  const [affectedNodes, setAffectedNodes] = useState<string[]>([]);
  const [affectedPods, setAffectedPods] = useState<AffectedPod[] | null>(null);
  const [restarting, setRestarting] = useState(false);
  const [restartMessage, setRestartMessage] = useState('');
  const [restartError, setRestartError] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const [removePhase, setRemovePhase] = useState('');
  const [removeError, setRemoveError] = useState<string | null>(null);
  /** The remove plan changed after the dialog opened: not an error, the user reviews and confirms again. */
  const [removePlanNotice, setRemovePlanNotice] = useState<string | null>(null);
  const [removeSuccess, setRemoveSuccess] = useState<string | null>(null);

  /* ---- derived ---- */
  const nodes = useMemo(() => (nodeList as NodeKindLite[]) || [], [nodeList]);
  const nns = useMemo(() => (nnsList as NodeNetworkStateKind[]) || [], [nnsList]);
  const mcps = useMemo(() => (mcpList as MachineConfigPoolKind[]) || [], [mcpList]);
  const nncps = useMemo(() => (nncpList as NncpKind[]) || [], [nncpList]);
  const nnces = useMemo(() => (nnceList as NnceKind[]) || [], [nnceList]);
  const nncesRef = useRef(nnces);
  nncesRef.current = nnces;

  const allNics = useMemo(() => physicalNicsFromNns(nns, nodes), [nns, nodes]);
  const nnsNames = useMemo(() => new Set(nns.map((item) => item.metadata.name)), [nns]);

  const mcpGroups = useMemo(
    () => buildMcpNicGroups(mcps, nodes, allNics, nnsNames),
    [mcps, nodes, allNics, nnsNames],
  );

  const selectedGroups = useMemo(
    () => mcpGroups.filter((g) => selectedMcpNames.includes(g.mcpName)),
    [mcpGroups, selectedMcpNames],
  );

  const selectedFingerprint = selectedGroups[0]?.identical ? selectedGroups[0].fingerprint : '';

  const scopeNodeNames = useMemo(() => {
    if (selectedGroups.length > 0) {
      return Array.from(new Set(selectedGroups.flatMap((g) => g.nodeNames))).sort();
    }
    return nns.map((item) => item.metadata.name).sort();
  }, [selectedGroups, nns]);

  const bridgeInventory = useMemo(
    () =>
      listBridgeInventory({
        nnsList: nns,
        nncps,
        nodes,
        scopeNodeNames,
      }),
    [nns, nncps, nodes, scopeNodeNames],
  );

  /** Every node of the selected pools. */
  const poolNodeNames = useMemo(
    () => Array.from(new Set(selectedGroups.flatMap((g) => g.nodeNames))).sort(),
    [selectedGroups],
  );
  /** The pool nodes the bridge is applied to. */
  const targetNodeNames = useMemo(
    () => selectTargetNodes(poolNodeNames, excludedNodeNames),
    [poolNodeNames, excludedNodeNames],
  );
  /**
   * One policy per node (hostname selector) when the user narrowed the pools to
   * some of their nodes, or when each node gets its own static address.
   */
  const perNodeMode = ipv4Mode === 'static' || targetNodeNames.length < poolNodeNames.length;

  const layoutNics: LayoutNic[] = useMemo(() => {
    if (!selectedFingerprint) return [];
    return layoutNicsForNodes(allNics, targetNodeNames, selectedFingerprint.split(','));
  }, [allNics, targetNodeNames, selectedFingerprint]);

  const usedBridgeNames = useMemo(
    () => collectUsedBridgeNames(nns, nncps, nodes, targetNodeNames),
    [nns, nncps, nodes, targetNodeNames],
  );

  const createdNames = created.policyNames;

  const clearCreated = useCallback(() => {
    setCreated({ policyNames: [], bridgeName: '' });
    setCreateError(null);
  }, []);

  useEffect(() => {
    setSelectedPort('');
    setCreated({ policyNames: [], bridgeName: '' });
    setCreateError(null);
  }, [selectedFingerprint]);

  useEffect(() => {
    if (!bridgeNameManual) {
      const suggested = suggestBridgeName(usedBridgeNames, bridgeType);
      setBridgeName(suggested);
    }
  }, [bridgeType, usedBridgeNames, bridgeNameManual]);

  useEffect(() => {
    setOvnMappings([{ localnet: '', bridge: bridgeName }]);
  }, [bridgeName]);

  useEffect(() => {
    // Forget exclusions of nodes that are no longer in any selected pool.
    setExcludedNodeNames((prev) => {
      const next = prev.filter((n) => poolNodeNames.includes(n));
      return next.length === prev.length ? prev : next;
    });
  }, [poolNodeNames]);

  /* ---- ipv4 config ---- */
  const ipv4: BridgeIpv4Config = useMemo(
    () => ({
      mode: ipv4Mode,
      // Bad input stays NaN so the address checks report it instead of using 24.
      prefixLength: /^\s*\d+\s*$/.test(prefixLength) ? parseInt(prefixLength, 10) : NaN,
      gateway,
    }),
    [ipv4Mode, prefixLength, gateway],
  );

  /* ---- shared ports ---- */
  const vlanPort = enableVlan && vlanId ? `${selectedPort}.${parseInt(vlanId, 10)}` : '';
  /** Whole-NIC port used by other networks (VLAN interfaces, br-ex, macvlan/ipvlan NADs). */
  const portShares = useMemo(
    () => (selectedPort && !vlanPort ? portUses(nns, [selectedPort], targetNodeNames, nadsByHost) : []),
    [nns, selectedPort, vlanPort, targetNodeNames, nadsByHost],
  );
  const portShareSummary = useMemo(() => summarizePortUses(portShares), [portShares]);
  /** A VLAN interface with the requested tag already exists (e.g. ODF's): bridging it is just as disruptive. */
  const vlanPortTakenOn = useMemo(
    () => (selectedPort && vlanPort ? existingInterfaceNodes(nns, vlanPort, targetNodeNames) : []),
    [nns, selectedPort, vlanPort, targetNodeNames],
  );
  /** Hard blocks per NIC on the targeted nodes (bond member, other bridge, br-ex, primary default route). */
  const nicBlocks = useMemo(
    () => portBlocksForNics(nns, layoutNics.map((nic) => nic.name), targetNodeNames),
    [layoutNics, nns, targetNodeNames],
  );
  const selectedPortBlocks = useMemo(
    () => portBlocks(nns, selectedPort, targetNodeNames),
    [nns, selectedPort, targetNodeNames],
  );
  /** The whole NIC cannot be bridged (a VLAN interface on it may still be). */
  const wholeNicBlocked = selectedPortBlocks.length > 0;
  const selectedPortAddress = useMemo(
    () => portAddressWarning(nns, selectedPort, targetNodeNames),
    [nns, selectedPort, targetNodeNames],
  );
  useEffect(() => setAllowSharedPort(false), [selectedPort, vlanPort]);

  /* ---- MTU ---- */
  const portMtu = useMemo(
    () => (selectedPort ? portMtuLimit(nns, selectedPort, targetNodeNames) : { limit: undefined, lowNodes: [] }),
    [nns, selectedPort, targetNodeNames],
  );
  const suggestedMtu = suggestMtu(portMtu.limit);
  const mtu = mtuOverride ?? suggestedMtu;
  useEffect(() => setMtuOverride(undefined), [selectedPort]);
  /** OVS bridges have no MTU; only a VLAN interface in front of one does. */
  const mtuApplies = bridgeType === 'linux-bridge' || Boolean(vlanPort);

  /* ---- plan / validation ---- */
  const ovnMappingIssues = useMemo(
    () =>
      bridgeType === 'ovs-bridge'
        ? validateOvnMappings({ mappings: ovnMappings, bridgeName, nnsList: nns, nodeNames: targetNodeNames })
        : [],
    [bridgeType, ovnMappings, bridgeName, nns, targetNodeNames],
  );

  const plan = useMemo(() => {
    const issues: { key: string; values?: Record<string, string> }[] = [];
    const warnings: { key: string; values?: Record<string, string> }[] = [];

    if (selectedGroups.length === 0) {
      issues.push({ key: 'Select at least one MachineConfigPool' });
    } else if (targetNodeNames.length === 0) {
      issues.push({ key: 'Select at least one node' });
    }

    if (!selectedPort) {
      issues.push({ key: 'Select a port interface for the bridge' });
    }

    const nameIssue = validateBridgeName(bridgeName);
    if (nameIssue) issues.push(nameIssue);

    if (ipv4.mode === 'static') {
      const addressCheck = checkNodeAddresses({
        nodeNames: targetNodeNames,
        addresses: nodeAddresses,
        prefixLength: ipv4.prefixLength ?? 24,
        gateway: ipv4.gateway,
        nns,
        targetInterface: bridgeName.trim(),
        clusterRanges,
      });
      issues.push(...addressCheck.issues);
      warnings.push(...addressCheck.warnings);
    } else {
      const ipv4Issue = validateIpv4(ipv4);
      if (ipv4Issue) issues.push(ipv4Issue);
    }

    if (enableVlan) {
      // An empty VLAN ID would silently bridge the whole NIC.
      const vlanIssue = validateVlanId(vlanId);
      if (vlanIssue) issues.push(vlanIssue);
    }

    if (selectedPort && mtuApplies) {
      const mtuIssue = validateMtu(mtu, portMtu.limit, selectedPort);
      if (mtuIssue) issues.push(mtuIssue);
    }

    if (bridgeName.trim() && usedBridgeNames.has(bridgeName.trim()) && !created.policyNames.length) {
      issues.push({
        key: 'An interface named {{name}} already exists on the targeted nodes or in a policy for them. Pick another name.',
        values: { name: bridgeName.trim() },
      });
    }

    // Hard blocks: refused here even if the UI let the port through.
    const blockIssues = portBlockIssues(selectedPortBlocks, Boolean(vlanPort));
    issues.push(...blockIssues);
    if (!vlanPort && blockIssues.length === 0 && selectedPortAddress) warnings.push(selectedPortAddress);
    if (blockIssues.length === 0 && portShares.length > 0 && !allowSharedPort) {
      issues.push({
        key: '{{port}} also carries other networks. Use a VLAN interface for the bridge, or confirm bridging the whole NIC below.',
        values: { port: selectedPort },
      });
    }
    if (vlanPortTakenOn.length > 0) {
      issues.push({
        key: 'VLAN interface {{name}} already exists on {{nodes}}. Bridging it would take down what uses it today; pick another VLAN ID.',
        values: { name: vlanPort, nodes: vlanPortTakenOn.join(', ') },
      });
    }

    issues.push(...ovnMappingIssues);

    if (selectedGroups.some(isControlPlaneMcp)) {
      warnings.push({
        key: 'Creating bridges on control-plane nodes can disrupt cluster networking if you select the primary interface.',
      });
    }
    const expressionsWarning = matchExpressionsWarning(selectedGroups);
    if (expressionsWarning) warnings.push(expressionsWarning);

    if (issues.length > 0) {
      return { policies: [] as NncpResource[], issues, warnings, targetNodeNames };
    }

    const mcpPlan = planNncpTargets(selectedGroups);
    const selectedMcpSuffix = selectedGroups
      .map((g) => g.mcpName)
      .sort()
      .join('-');

    const targets: { nodeSelector: Record<string, string>; policyName: string; nodeName?: string }[] =
      perNodeMode || mcpPlan.mode === 'per-node'
        ? perNodeTargets(targetNodeNames, bridgeName.trim(), sanitizeK8sName)
        : mcpPlan.targets.map((target) => ({
            nodeSelector: target.nodeSelector,
            policyName:
              mcpPlan.targets.length === 1
                ? sanitizeK8sName(`${bridgeName.trim()}-${selectedMcpSuffix}`)
                : sanitizeK8sName(`${bridgeName.trim()}-${target.mcpName || 'node'}`),
          }));

    const policies = targets.map((target) => {
      const policyName = target.policyName;
      const targetIpv4: BridgeIpv4Config =
        ipv4.mode === 'static' && target.nodeName
          ? { ...ipv4, address: (nodeAddresses[target.nodeName] || '').trim() }
          : ipv4;

      const buildOpts: BuildBridgeNncpOpts = {
        bridgeName: bridgeName.trim(),
        bridgeType,
        portName: selectedPort,
        vlanTag: enableVlan && vlanId ? parseInt(vlanId, 10) : undefined,
        vlanBaseIface: enableVlan && vlanId ? selectedPort : undefined,
        bridgeOptions: {
          stp: stpEnabled,
          mcastSnooping: bridgeType === 'ovs-bridge' ? mcastSnooping : undefined,
          allowExtraPatchPorts: bridgeType === 'ovs-bridge' ? allowExtraPatchPorts : undefined,
        },
        ovnBridgeMappings: bridgeType === 'ovs-bridge' ? ovnMappings.filter((m) => m.localnet.trim()) : undefined,
        ipv4: targetIpv4,
        nodeSelector: target.nodeSelector,
        policyName,
        mtu: mtuApplies ? mtu : undefined,
      };

      return buildBridgeNncp(buildOpts);
    });

    return { policies, issues, warnings, targetNodeNames };
  }, [
    selectedGroups,
    selectedPort,
    bridgeName,
    bridgeType,
    enableVlan,
    vlanId,
    stpEnabled,
    mcastSnooping,
    allowExtraPatchPorts,
    ovnMappings,
    ovnMappingIssues,
    ipv4,
    targetNodeNames,
    perNodeMode,
    nodeAddresses,
    nns,
    clusterRanges,
    usedBridgeNames,
    created.policyNames.length,
    portShares,
    allowSharedPort,
    selectedPortBlocks,
    selectedPortAddress,
    vlanPortTakenOn,
    vlanPort,
    mtu,
    mtuApplies,
    portMtu.limit,
  ]);

  const previewYaml = useMemo(() => {
    if (plan.policies.length === 0) return '';
    return plan.policies
      .map((p) => toYaml(p as unknown as Parameters<typeof toYaml>[0]))
      .join('---\n');
  }, [plan.policies]);

  // What the Remove dialog shows, planned once when it opens (requestRemove).
  // During removal the policies change, and a live plan would drop lines such
  // as "Also removes the VLAN interface..." halfway through.
  const [removePlanPreview, setRemovePlanPreview] = useState<BridgeRemovePlan | null>(null);
  // Latest inputs, so a plan made after an await uses the current cluster state.
  const removeInputs = useRef({ selectedGroups, nodes, nnsList: nns, nncps, scopeNodeNames, nads });
  removeInputs.current = { selectedGroups, nodes, nnsList: nns, nncps, scopeNodeNames, nads };
  const planRemoval = useCallback(
    (item: BridgeInventoryItem) => planBridgeRemoval({ item, ...removeInputs.current }),
    [],
  );
  const removeShareSummary = useMemo(
    () => summarizePortUses(removePlanPreview?.sharedPorts || []),
    [removePlanPreview],
  );

  /* ---- handlers ---- */
  const toggleMcp = useCallback(
    (name: string, checked: boolean) => {
      setSelectedMcpNames((prev) => (checked ? [...prev, name] : prev.filter((x) => x !== name)));
      dashboardLogger.info(LOG_ACTION, 'MCP selection changed', `${checked ? 'selected' : 'deselected'} ${name}`);
      clearCreated();
    },
    [clearCreated],
  );

  const toggleNode = useCallback(
    (name: string, checked: boolean) => {
      setExcludedNodeNames((prev) => (checked ? prev.filter((x) => x !== name) : [...prev, name]));
      dashboardLogger.info(LOG_ACTION, 'Node selection changed', `${checked ? 'selected' : 'deselected'} ${name}`);
      clearCreated();
    },
    [clearCreated],
  );

  const setNodeAddress = useCallback((nodeName: string, value: string) => {
    setNodeAddresses((prev) => ({ ...prev, [nodeName]: value }));
  }, []);

  const fillAddresses = useCallback(() => {
    const first = targetNodeNames[0];
    if (!first) return;
    setNodeAddresses((prev) => ({ ...prev, ...fillSequentialAddresses(prev[first] || '', targetNodeNames) }));
  }, [targetNodeNames]);

  const goNetworkHub = () => {
    navigate('/community-tools/network');
  };

  /* ---- restart pods that lost their Multus interfaces ---- */
  const loadAffectedPods = useCallback(async (nadNames: string[], nodeNames: string[]) => {
    setRestartError(null);
    try {
      setAffectedPods(await findPodsOnNads(nadNames, nodeNames));
    } catch (err) {
      setRestartError(getK8sErrorMessage(err));
    }
  }, []);

  const restartAffectedPods = useCallback(async () => {
    if (!affectedPods?.length) return;
    setRestarting(true);
    setRestartError(null);
    try {
      const { restarted, skipped } = await restartPodsOneByOne(affectedPods, setRestartMessage);
      setRestartMessage(
        t('Restarted {{count}} pods.', { count: restarted.length }) +
          (skipped.length ? ' ' + t('Not restarted (no controller to recreate them): {{pods}}', { pods: skipped.join(', ') }) : ''),
      );
      setAffectedPods([]);
      setAffectedNads([]);
    } catch (err) {
      setRestartError(getK8sErrorMessage(err));
    } finally {
      setRestarting(false);
    }
  }, [affectedPods, t]);

  const waitForNncpApply = useCallback(
    async (
      name: string,
      minGeneration: number,
      startedAtMs: number,
      onPhase: (message: string) => void = setRemovePhase,
    ) => {
      const deadline = Date.now() + NNCP_APPLY_TIMEOUT_MS;
      while (Date.now() < deadline) {
        const nncp = (await k8sGet({
          model: NodeNetworkConfigurationPolicyModel,
          name,
        })) as NncpKind;
        const outcome = nncpApplyOutcome(nncp, {
          minGeneration,
          startedAtMs,
          nnces: nncesRef.current,
        });
        const progress = nnceProgressSummary(nncesRef.current, name, minGeneration);
        if (progress.total > 0) {
          onPhase(
            t('Waiting for NMState to apply {{name}} ({{ready}}/{{total}} nodes)...', {
              name,
              ready: String(progress.ready),
              total: String(progress.total),
            }),
          );
        } else {
          onPhase(t('Waiting for NMState to apply {{name}}...', { name }));
        }
        if (outcome === 'success') return;
        if (outcome === 'failed') {
          throw new Error(nncpFailMessage(nncp));
        }
        await sleep(NNCP_APPLY_POLL_MS);
      }
      throw new Error(t('Timed out waiting for NMState to apply {{name}}', { name }));
    },
    [t],
  );

  const handleCreate = useCallback(async () => {
    if (plan.policies.length === 0 || plan.issues.length > 0) return;
    setCreating(true);
    setCreateError(null);
    setCreated({ policyNames: [], bridgeName: '' });
    const policyNames = plan.policies.map((p) => p.metadata.name);
    dashboardLogger.info(
      LOG_ACTION,
      'Create started',
      `bridge=${bridgeName.trim()} type=${bridgeType} port=${selectedPort} policies=${policyNames.join(',')}`,
    );

    const succeeded: string[] = [];
    try {
      // maxUnavailable only throttles within one policy. With several policies
      // (one per node, or one per pool) the next is created only after NMState
      // has applied the previous one, so nodes never reconfigure all at once
      // and a failing policy stops the rollout.
      for (let i = 0; i < plan.policies.length; i++) {
        const policy = plan.policies[i];
        const startedAtMs = Date.now();
        await k8sCreate({
          model: NodeNetworkConfigurationPolicyModel,
          data: policy as unknown as K8sResourceCommon,
        });
        succeeded.push(policy.metadata.name);
        // Record progress so the plan does not flag the bridge name as taken.
        setCreated({ policyNames: [...succeeded], bridgeName: bridgeName.trim() });
        if (i < plan.policies.length - 1) {
          await waitForNncpApply(policy.metadata.name, 1, startedAtMs, setCreatePhase);
        }
      }
      dashboardLogger.info(LOG_ACTION, 'Create succeeded', succeeded.join(', '));
      setCreated({ policyNames: succeeded, bridgeName: bridgeName.trim() });
      if (portShareSummary.nads.length > 0) {
        // Whole-NIC bridge on a shared NIC (confirmed): those pods lose their interfaces.
        setAffectedNads(portShareSummary.nads);
        setAffectedNodes(plan.targetNodeNames);
        void loadAffectedPods(portShareSummary.nads, plan.targetNodeNames);
      }
    } catch (err) {
      const msg = getK8sErrorMessage(err);
      dashboardLogger.error(LOG_ACTION, 'Create failed', msg);
      const notCreated = plan.policies.map((p) => p.metadata.name).filter((n) => !succeeded.includes(n));
      const suffix =
        (succeeded.length > 0 ? ` ${t('Created before failure')}: ${succeeded.join(', ')}.` : '') +
        (notCreated.length > 0 ? ` ${t('Not created')}: ${notCreated.join(', ')}.` : '');
      setCreateError(`${msg}${suffix}`);
      if (succeeded.length > 0) {
        setCreated({ policyNames: succeeded, bridgeName: bridgeName.trim() });
      }
    } finally {
      setCreating(false);
      setCreatePhase('');
    }
  }, [
    plan.policies,
    plan.issues.length,
    plan.targetNodeNames,
    bridgeName,
    bridgeType,
    selectedPort,
    t,
    portShareSummary,
    loadAffectedPods,
    waitForNncpApply,
  ]);

  const handleCreateAnother = useCallback(() => {
    const nextName = suggestBridgeName(usedBridgeNames, bridgeType);
    dashboardLogger.info(LOG_ACTION, 'Create another bridge', `next=${nextName}`);
    clearCreated();
    setBridgeNameManual(false);
    setBridgeName(nextName);
    setSelectedPort('');
    setEnableVlan(false);
    setVlanId('');
  }, [usedBridgeNames, bridgeType, clearCreated]);

  const closeRemoveModal = useCallback(() => {
    if (removing) return;
    setRemoveTarget(null);
    setRemoveError(null);
    setRemovePlanNotice(null);
    setAllowSharedRemove(false);
  }, [removing]);


  const handleRemove = useCallback(
    async (item: BridgeInventoryItem) => {
      const removalPlan = planRemoval(item);
      setRemovePlanNotice(null);
      if (removalPlan.issues.length > 0) {
        const msg = removalPlan.issues.map((issue) => t(issue.key, issue.values)).join(' ');
        dashboardLogger.warn(LOG_ACTION, 'Remove blocked', msg);
        setRemovePlanPreview(removalPlan);
        setRemoveError(msg);
        return;
      }
      // The dialog's consent and lines come from the plan made when it opened.
      // If the cluster changed since, show the new plan and ask again.
      if (removePlanChanged(removePlanPreview, removalPlan)) {
        dashboardLogger.warn(LOG_ACTION, 'Remove plan changed', item.name);
        setRemovePlanPreview(removalPlan);
        setAllowSharedRemove(false);
        setRemoveError(null);
        setRemovePlanNotice(t('What Remove would do has changed since this dialog opened. Review it and confirm again.'));
        return;
      }
      if (removalPlan.sharedPorts.length > 0 && !allowSharedRemove) return;

      setRemoving(true);
      setRemoveError(null);
      setRemoveSuccess(null);
      dashboardLogger.info(
        LOG_ACTION,
        'Remove started',
        `bridge=${item.name} patch=${removalPlan.patchPolicyNames.join(',')} create=${removalPlan.createPolicies
          .map((p) => p.metadata.name)
          .join(',')} delete=${removalPlan.deletePolicyNames.join(',')} skipApply=${removalPlan.skipApply}`,
      );

      try {
        const applied: string[] = [];
        if (!removalPlan.skipApply) {
          for (const name of removalPlan.patchPolicyNames) {
            setRemovePhase(t('Setting {{name}} to absent...', { name: item.name }));
            const current = (await k8sGet({
              model: NodeNetworkConfigurationPolicyModel,
              name,
            })) as NncpKind;
            const updated = (await k8sUpdate({
              model: NodeNetworkConfigurationPolicyModel,
              data: {
                ...current,
                // Policies from older versions get the extension label too.
                metadata: { ...current.metadata, labels: { ...(current.metadata.labels || {}), ...bridgeToolLabels() } },
                spec: {
                  ...(current.spec || {}),
                  nodeSelector: current.spec?.nodeSelector || {},
                  maxUnavailable: NNCP_MAX_UNAVAILABLE,
                  desiredState: removalPlan.patchDesiredStates[name] || removalPlan.desiredState,
                },
              } as unknown as K8sResourceCommon,
            })) as NncpKind;
            const gen = updated.metadata.generation ?? (current.metadata.generation || 0) + 1;
            applied.push(updated.metadata.name);
            await waitForNncpApply(updated.metadata.name, gen, Date.now());
          }

          for (const policy of removalPlan.createPolicies) {
            setRemovePhase(t('Setting {{name}} to absent...', { name: item.name }));
            const createdPolicy = (await k8sCreate({
              model: NodeNetworkConfigurationPolicyModel,
              data: policy as unknown as K8sResourceCommon,
            })) as NncpKind;
            const gen = createdPolicy.metadata.generation ?? 1;
            applied.push(createdPolicy.metadata.name);
            await waitForNncpApply(createdPolicy.metadata.name, gen, Date.now());
          }
        }

        dashboardLogger.info(
          LOG_ACTION,
          'Absent applied',
          applied.length > 0 ? applied.join(',') : 'skipped',
        );

        for (const name of removalPlan.deletePolicyNames) {
          setRemovePhase(t('Deleting policy {{name}}...', { name }));
          await k8sDelete({
            model: NodeNetworkConfigurationPolicyModel,
            resource: {
              apiVersion: 'nmstate.io/v1',
              kind: 'NodeNetworkConfigurationPolicy',
              metadata: { name },
            },
          });
        }

        dashboardLogger.info(
          LOG_ACTION,
          'Remove succeeded',
          `bridge=${item.name} policies=${removalPlan.deletePolicyNames.join(',')}`,
        );
        setRemoveSuccess(
          removalPlan.skipApply
            ? t('Deleted leftover policy for {{name}}.', { name: item.name })
            : t('Removed bridge {{name}}.', { name: item.name }),
        );
        const nadNames = summarizePortUses(removalPlan.sharedPorts).nads;
        if (nadNames.length > 0) {
          setAffectedNads(nadNames);
          setAffectedNodes(removalPlan.targetNodeNames);
          void loadAffectedPods(nadNames, removalPlan.targetNodeNames);
        }
        setRemoveTarget(null);
        setAllowSharedRemove(false);
        setRemovePhase('');
      } catch (err) {
        const msg = getK8sErrorMessage(err);
        dashboardLogger.error(LOG_ACTION, 'Remove failed', msg);
        setRemoveError(msg);
        // Part of the removal may have happened: show what a retry would do.
        setRemovePlanPreview(planRemoval(item));
      } finally {
        setRemoving(false);
      }
    },
    [planRemoval, removePlanPreview, allowSharedRemove, t, waitForNncpApply, loadAffectedPods],
  );

  const requestRemove = useCallback(
    (item: BridgeInventoryItem) => {
      setRemovePlanPreview(planRemoval(item));
      setRemoveTarget(item);
      setRemoveError(null);
      setRemovePlanNotice(null);
      setRemoveSuccess(null);
    },
    [planRemoval],
  );

  /* ---- loading ---- */
  const nmstateMissing = useNmstateMissing();
  // Same CRD watch as useNmstateMissing (the SDK shares it): is the CRD there?
  const [nnsCrd] = useK8sWatchResource<K8sResourceCommon>({
    groupVersionKind: {
      group: CustomResourceDefinitionModel.apiGroup,
      version: CustomResourceDefinitionModel.apiVersion,
      kind: CustomResourceDefinitionModel.kind,
    },
    name: NNS_CRD,
  });
  const nmstate = nmstateStatus(nnsError, nmstateMissing, Boolean(nnsCrd?.metadata?.name));
  // NMState's CRDs are not installed: the page shows the install screen.
  const nmstateAbsent = nmstate === 'absent';
  const nnsReady = nnsLoaded || Boolean(nnsError) || nmstateMissing;
  const nodesReady = nodesLoaded || Boolean(nodesError);
  const mcpsReady = mcpsLoaded || Boolean(mcpError);

  const stateColor = (state: string): 'green' | 'grey' | 'orange' => {
    const s = state.toLowerCase();
    if (s === 'up') return 'green';
    if (s === 'down') return 'grey';
    return 'orange';
  };

  const mcpHelper = (group: McpNicGroup): string => {
    const nodeCount = String(group.nodeNames.length);
    if (group.nodeNames.length === 0) return t('No nodes in this pool');
    if (group.noPhysicalNics) {
      return t('{{nodeCount}} nodes, no physical NICs (cannot use as a group)', { nodeCount });
    }
    if (group.missingNns.length > 0) {
      return t('{{nodeCount}} nodes, missing NIC data for some nodes (cannot use as a group)', { nodeCount });
    }
    if (group.mixed) {
      return t('{{nodeCount}} nodes, mixed NIC layouts (cannot use as a group)', { nodeCount });
    }
    if (group.identical) {
      return t('{{nodeCount}} nodes, identical NICs ({{nics}})', { nodeCount, nics: group.fingerprint });
    }
    return t('{{nodeCount}} nodes, mixed NIC layouts (cannot use as a group)', { nodeCount });
  };

  const enslavedLabel = (nic: LayoutNic): string | null => {
    if (nic.enslavedNodeCount === 0 || nic.enslavedControllers.length === 0) return null;
    const controller = nic.enslavedControllers.join(', ');
    if (nic.enslavedNodeCount === nic.targetNodeCount) {
      return `${t('Currently in')} ${controller}`;
    }
    return t('Currently in {{controller}} on {{enslaved}} of {{total}} nodes', {
      controller,
      enslaved: String(nic.enslavedNodeCount),
      total: String(nic.targetNodeCount),
    });
  };

  if (!nnsReady || !nodesReady || !mcpsReady) {
    return (
      <PageSection>
        <Bullseye>
          <Spinner size="xl" />
        </Bullseye>
      </PageSection>
    );
  }

  /* ---- error states ---- */
  const renderDiscoveryError = (): React.ReactNode => {
    if (mcpError && isMissingCrdError(mcpError)) {
      return (
        <EmptyState titleText={t('MachineConfigPool resources are not available.')} icon={ExclamationCircleIcon} headingLevel="h2">
          <EmptyStateBody>{getK8sErrorMessage(mcpError)}</EmptyStateBody>
        </EmptyState>
      );
    }
    if (mcpError && isForbiddenError(mcpError)) {
      return (
        <EmptyState titleText={t('You do not have permission to list MachineConfigPool resources.')} icon={ExclamationCircleIcon} headingLevel="h2">
          <EmptyStateBody>{getK8sErrorMessage(mcpError)}</EmptyStateBody>
        </EmptyState>
      );
    }
    if (mcpError) {
      return (
        <Alert variant="danger" title={t('Failed to load MachineConfigPools')} isInline>
          {getK8sErrorMessage(mcpError)}
        </Alert>
      );
    }

    if (nmstateAbsent) {
      return <NmstateSetup missing />;
    }
    if (nmstate === 'reload') {
      return (
        <Alert variant="info" title={t('NMState is installed; reload the console to finish')} isInline>
          {t('The console has not registered the NMState resource types yet.')}{' '}
          <Button variant="link" isInline onClick={() => window.location.reload()}>
            {t('Reload')}
          </Button>
        </Alert>
      );
    }
    if (nnsError && isForbiddenError(nnsError)) {
      return (
        <EmptyState titleText={t('You do not have permission to list NodeNetworkState resources.')} icon={ExclamationCircleIcon} headingLevel="h2">
          <EmptyStateBody>{getK8sErrorMessage(nnsError)}</EmptyStateBody>
        </EmptyState>
      );
    }
    if (nnsError) {
      return (
        <Alert variant="danger" title={t('Failed to load NodeNetworkState')} isInline>
          {getK8sErrorMessage(nnsError)}
        </Alert>
      );
    }

    if (nns.length === 0) {
      return <NmstateSetup missing={false} />;
    }
    if (mcps.length === 0) {
      return (
        <EmptyState titleText={t('No MachineConfigPools found')} icon={NetworkIcon} headingLevel="h2">
          <EmptyStateBody>{t('MachineConfigPools are required to group nodes that share a NIC layout.')}</EmptyStateBody>
        </EmptyState>
      );
    }
    return null;
  };

  const discoveryError = renderDiscoveryError();
  const mixedGroups = mcpGroups.filter((g) => g.mixed || g.missingNns.length > 0 || g.noPhysicalNics);
  const showBridgeForm = !discoveryError;

  /* ---- render ---- */
  return (
    <>
      <DocumentTitle>{t('Network Bridge')}</DocumentTitle>

      <PageSection type="breadcrumb">
        <Breadcrumb>
          <BreadcrumbItem
            component="a"
            onClick={(e) => {
              e.preventDefault();
              goNetworkHub();
            }}
          >
            {t('Network')}
          </BreadcrumbItem>
          <BreadcrumbItem isActive>{t('Network Bridge')}</BreadcrumbItem>
        </Breadcrumb>
      </PageSection>

      <ListPageHeader title={t('Network Bridge')} />

      <PageSection>
        <Stack hasGutter>
          <StackItem>
            <CommunityDisclaimer />
          </StackItem>
          <StackItem>
            <p className="netbridge-lead">
              {t(
                'Create linux-bridge or ovs-bridge interfaces on cluster nodes using NMState. Select MachineConfigPools that share the same physical NIC names, choose a port, and configure bridge options.',
              )}
            </p>
            <p className="netbridge-lead">
              {t(
                'NMState applies each policy to matching nodes. Deleting a policy does not remove a live bridge — Remove sets the bridge to absent first.',
              )}
            </p>
          </StackItem>

          {nodesError && (
            <StackItem>
              <Alert variant="warning" title={t('Could not list Kubernetes Nodes')} isInline>
                {t('Node membership for each pool may be incomplete.')} {getK8sErrorMessage(nodesError)}
              </Alert>
            </StackItem>
          )}

          {nncpError && nmstate === 'ok' && (
            <StackItem>
              <Alert variant="warning" title={t('Could not list existing network policies')} isInline>
                {t('Bridge name uniqueness against existing policies cannot be checked.')} {getK8sErrorMessage(nncpError)}
              </Alert>
            </StackItem>
          )}

          {/* Section A: MachineConfigPool Selection */}
          {discoveryError ? (
            <StackItem>{discoveryError}</StackItem>
          ) : (
            <StackItem>
              <Card>
                <CardTitle>
                  <Title headingLevel="h2">{t('MachineConfigPools')}</Title>
                </CardTitle>
                <CardBody>
                  <Stack hasGutter>
                    {mixedGroups.length > 0 && (
                      <StackItem>
                        <Alert variant="warning" title={t('Some pools have mixed NIC layouts')} isInline>
                          {t('A MachineConfigPool can be used as a group only when every node in it has the same physical ethernet interface names. Mixed pools are disabled.')}
                        </Alert>
                      </StackItem>
                    )}
                    <StackItem>
                      <Form>
                        <FormGroup label={t('Apply this bridge to')} fieldId="netbridge-mcps" isRequired>
                          <div className="netbridge-mcp-list">
                            {mcpGroups.map((group) => {
                              const compatible = canSelectMcpWith(selectedGroups, group);
                              const checked = selectedMcpNames.includes(group.mcpName);
                              const disabled = !checked && !compatible;
                              const description = !group.identical
                                ? mcpHelper(group)
                                : !compatible
                                  ? t('Different NIC layout than the selected pool(s)')
                                  : mcpHelper(group);
                              return (
                                <Checkbox
                                  key={group.mcpName}
                                  id={`netbridge-mcp-${group.mcpName}`}
                                  className="netbridge-mcp-item"
                                  label={group.mcpName}
                                  description={description}
                                  isChecked={checked}
                                  isDisabled={disabled}
                                  onChange={(_event, isChecked) => toggleMcp(group.mcpName, Boolean(isChecked))}
                                />
                              );
                            })}
                          </div>
                          <FormHelperText>
                            <HelperText>
                              <HelperTextItem>
                                {t('Multiple pools can be selected only when they share the same physical NIC names.')}
                              </HelperTextItem>
                            </HelperText>
                          </FormHelperText>
                        </FormGroup>
                        {poolNodeNames.length > 0 && (
                          <FormGroup label={t('Nodes')} fieldId="netbridge-nodes" isRequired>
                            <div className="netbridge-node-list">
                              {poolNodeNames.map((nodeName) => (
                                <Checkbox
                                  key={nodeName}
                                  id={`netbridge-node-${nodeName}`}
                                  label={nodeName}
                                  isChecked={targetNodeNames.includes(nodeName)}
                                  onChange={(_event, isChecked) => toggleNode(nodeName, Boolean(isChecked))}
                                />
                              ))}
                            </div>
                            <FormHelperText>
                              <HelperText>
                                <HelperTextItem>
                                  {t('Untick nodes to leave them out. When only some nodes of a pool are selected, or with static IPv4, one policy is created per node, and the policies are applied one after another. Per-node policies do not cover nodes that join the pool later.')}
                                </HelperTextItem>
                              </HelperText>
                            </FormHelperText>
                          </FormGroup>
                        )}
                      </Form>
                    </StackItem>
                  </Stack>
                </CardBody>
              </Card>
            </StackItem>
          )}

          {/* Section B: Existing Bridges */}
          {showBridgeForm && (
            <StackItem>
              <Card>
                <CardTitle>
                  <Title headingLevel="h2">{t('Existing bridges')}</Title>
                </CardTitle>
                <CardBody>
                  {bridgeInventory.length === 0 ? (
                    <p className="netbridge-lead">
                      {t('No bridges found on the selected pools. Create one below, or select pools to scope the list.')}
                    </p>
                  ) : (
                    <>
                      <p className="netbridge-lead">
                        {t('Remove sets the bridge to absent with NMState, waits for the policy to apply, then deletes the policy.')}
                      </p>
                      <div className="netbridge-table-wrap">
                        <Table aria-label={t('Existing bridges')} variant="compact">
                          <Thead>
                            <Tr>
                              <Th>{t('Bridge')}</Th>
                              <Th>{t('Type')}</Th>
                              <Th>{t('Port(s)')}</Th>
                              <Th>{t('Nodes')}</Th>
                              <Th>{t('Policy')}</Th>
                              <Th>{t('Remove')}</Th>
                            </Tr>
                          </Thead>
                          <Tbody>
                            {bridgeInventory.map((item) => {
                              const protectedBrEx = item.brExNodeNames.length > 0;
                              const leftover = item.nncpAlreadyAbsent && !item.inNns;
                              const busy = removing && removeTarget?.name === item.name;
                              const removeLabel = leftover ? t('Delete policy') : t('Remove');
                              const button = (
                                <Button
                                  variant="danger"
                                  isDisabled={!item.canRemove || removing}
                                  isLoading={busy}
                                  onClick={() => requestRemove(item)}
                                >
                                  {busy ? t('Removing...') : removeLabel}
                                </Button>
                              );
                              return (
                                <Tr key={item.name}>
                                  <Td dataLabel={t('Bridge')}>
                                    <div>{item.name}</div>
                                    {protectedBrEx && (
                                      <Label isCompact color="red" className="netbridge-bridge-flag">
                                        {t('Protected: carries br-ex')}
                                      </Label>
                                    )}
                                    {leftover && (
                                      <Label isCompact color="grey" className="netbridge-bridge-flag">
                                        {t('Already absent on nodes')}
                                      </Label>
                                    )}
                                    {item.managedByTool && !leftover && (
                                      <div className="netbridge-enslaved">{t('Created by Network Bridge')}</div>
                                    )}
                                  </Td>
                                  <Td dataLabel={t('Type')}>
                                    <Label isCompact color={item.type === 'ovs-bridge' ? 'blue' : 'green'}>
                                      {item.type === 'ovs-bridge' ? 'OVS' : 'Linux'}
                                    </Label>
                                  </Td>
                                  <Td dataLabel={t('Port(s)')}>{item.ports.length > 0 ? item.ports.join(', ') : '—'}</Td>
                                  <Td dataLabel={t('Nodes')}>
                                    {item.nodeNames.length > 0
                                      ? `${item.nodeNames.length}: ${item.nodeNames.join(', ')}`
                                      : leftover
                                        ? t('Not present')
                                        : '—'}
                                  </Td>
                                  <Td dataLabel={t('Policy')}>
                                    {item.nncpNames.length === 0
                                      ? '—'
                                      : item.nncpNames.map((name) => (
                                          <div key={name}>
                                            <Button variant="link" isInline component="a" href={nncpConsolePath(name)}>
                                              {name}
                                            </Button>
                                          </div>
                                        ))}
                                  </Td>
                                  <Td dataLabel={t('Remove')}>
                                    {item.blockReason ? (
                                      <Tooltip content={t(item.blockReason.key, item.blockReason.values)}>
                                        <span className="netbridge-remove-wrap">{button}</span>
                                      </Tooltip>
                                    ) : (
                                      button
                                    )}
                                  </Td>
                                </Tr>
                              );
                            })}
                          </Tbody>
                        </Table>
                      </div>
                      {bridgeInventory.some((i) => i.brExNodeNames.length > 0) && (
                        <Alert className="netbridge-bridge-alert" variant="info" isInline title={t('br-ex is the cluster default network')}>
                          {t('OpenShift OVN uses br-ex as the node default network. This tool will not absent a bridge that br-ex is built on.')}
                        </Alert>
                      )}
                    </>
                  )}
                </CardBody>
              </Card>
            </StackItem>
          )}

          {removeSuccess && (
            <StackItem>
              <Alert variant="success" title={t('Bridge removed')} isInline isLiveRegion>
                {removeSuccess}
              </Alert>
            </StackItem>
          )}

          {(affectedNads.length > 0 || restartMessage || restartError) && (
            <StackItem>
              <Alert
                variant={restartError ? 'danger' : affectedNads.length > 0 ? 'warning' : 'success'}
                isInline
                title={affectedNads.length > 0 ? t('Pods lost their network interfaces') : t('Pod restarts')}
              >
                <Stack hasGutter>
                  {affectedNads.length > 0 && (
                    <StackItem>
                      {t('The NIC was re-activated, so pods on {{nads}} no longer have those interfaces. Restart them once the policy is Available on every node: one at a time, Ceph monitors first, each waiting for its replacement to be Ready.', {
                        nads: affectedNads.join(', '),
                      })}
                    </StackItem>
                  )}
                  {affectedPods && affectedPods.length > 0 && (
                    <StackItem>
                      {t('{{count}} pods: {{pods}}', {
                        count: affectedPods.length,
                        pods: affectedPods.map((p) => `${p.namespace}/${p.name}`).join(', '),
                      })}
                    </StackItem>
                  )}
                  {restartMessage && <StackItem>{restartMessage}</StackItem>}
                  {restartError && <StackItem>{restartError}</StackItem>}
                  {affectedNads.length > 0 && (
                    <StackItem>
                      <Button
                        variant="primary"
                        onClick={() => void restartAffectedPods()}
                        isLoading={restarting}
                        isDisabled={restarting || !affectedPods || affectedPods.length === 0}
                      >
                        {t('Restart affected pods')}
                      </Button>{' '}
                      <Button variant="link" onClick={() => void loadAffectedPods(affectedNads, affectedNodes)} isDisabled={restarting}>
                        {t('Refresh list')}
                      </Button>{' '}
                      <Button
                        variant="link"
                        onClick={() => {
                          setAffectedNads([]);
                          setAffectedPods(null);
                          setRestartMessage('');
                          setRestartError(null);
                        }}
                        isDisabled={restarting}
                      >
                        {t('Dismiss')}
                      </Button>
                    </StackItem>
                  )}
                </Stack>
              </Alert>
            </StackItem>
          )}

          {/* Section C: Bridge Configuration */}
          {showBridgeForm && selectedFingerprint && (
            <StackItem>
              <Card>
                <CardTitle>
                  <Title headingLevel="h2">{t('Bridge Configuration')}</Title>
                </CardTitle>
                <CardBody>
                  <Form>
                    {/* Bridge Type toggle */}
                    <FormGroup label={t('Bridge Type')} fieldId="netbridge-type">
                      <ToggleGroup aria-label={t('Bridge Type')}>
                        <ToggleGroupItem
                          text={t('Linux Bridge')}
                          buttonId="netbridge-type-linux"
                          isSelected={bridgeType === 'linux-bridge'}
                          onChange={() => setBridgeType('linux-bridge')}
                        />
                        <ToggleGroupItem
                          text={t('OVS Bridge')}
                          buttonId="netbridge-type-ovs"
                          isSelected={bridgeType === 'ovs-bridge'}
                          onChange={() => setBridgeType('ovs-bridge')}
                        />
                      </ToggleGroup>
                    </FormGroup>

                    {/* Port Selection */}
                    <FormGroup label={t('Port Interface')} fieldId="netbridge-port" isRequired>
                      {layoutNics.length === 0 ? (
                        <EmptyState titleText={t('No physical NICs found')} icon={NetworkIcon} headingLevel="h3">
                          <EmptyStateBody>
                            {t('No ethernet or bond interfaces were found on targeted nodes after filtering virtual and CNI devices.')}
                          </EmptyStateBody>
                        </EmptyState>
                      ) : (
                        <div className="netbridge-table-wrap">
                          <Table aria-label={t('Select port interface')} variant="compact">
                            <Thead>
                              <Tr>
                                <Th screenReaderText={t('Select')} />
                                <Th>{t('Interface')}</Th>
                                <Th>{t('Type')}</Th>
                                <Th>{t('State')}</Th>
                                <Th>{t('Speed')}</Th>
                                <Th>{t('MTU')}</Th>
                              </Tr>
                            </Thead>
                            <Tbody>
                              {layoutNics.map((nic) => {
                                const enslaved = enslavedLabel(nic);
                                const blocks = nicBlocks.get(nic.name) || [];
                                /** Not even a VLAN interface on it can be bridged. */
                                const unusable = blocks.some((b) => !b.vlanOk);
                                return (
                                  <Tr key={nic.name}>
                                    <Td>
                                      <Radio
                                        id={`netbridge-port-${nic.name}`}
                                        name="netbridge-port"
                                        isChecked={selectedPort === nic.name}
                                        isDisabled={unusable}
                                        onChange={() => {
                                          setSelectedPort(nic.name);
                                          clearCreated();
                                        }}
                                        aria-label={`${t('Select')} ${nic.name}`}
                                      />
                                    </Td>
                                    <Td dataLabel={t('Interface')}>
                                      {nic.name}
                                      {enslaved && <div className="netbridge-enslaved">{enslaved}</div>}
                                      {blocks.length > 0 && (
                                        <div className="netbridge-enslaved">
                                          <Tooltip content={blocks.map((b) => t(b.message.key, b.message.values)).join(' ')}>
                                            <Label isCompact color={unusable ? 'red' : 'orange'} tabIndex={0}>
                                              {unusable ? t('Cannot be bridged') : t('VLAN interface only')}
                                            </Label>
                                          </Tooltip>
                                        </div>
                                      )}
                                    </Td>
                                    <Td dataLabel={t('Type')}>
                                      <Label isCompact color={nic.type === 'bond' ? 'blue' : 'grey'}>
                                        {nic.type}
                                      </Label>
                                    </Td>
                                    <Td dataLabel={t('State')}>
                                      <Label isCompact color={stateColor(nic.state)}>
                                        {nic.stateMixed ? t('mixed') : nic.state}
                                      </Label>
                                    </Td>
                                    <Td dataLabel={t('Speed')}>
                                      {nic.speedMixed ? t('mixed') : formatSpeed(nic.speedMbps)}
                                    </Td>
                                    <Td dataLabel={t('MTU')}>
                                      {nic.mtuMin === undefined
                                        ? '—'
                                        : nic.mtuMin === nic.mtuMax
                                          ? String(nic.mtuMin)
                                          : `${nic.mtuMin}–${nic.mtuMax}`}
                                    </Td>
                                  </Tr>
                                );
                              })}
                            </Tbody>
                          </Table>
                        </div>
                      )}
                      <FormHelperText>
                        <HelperText>
                          <HelperTextItem>
                            {t('Select the ethernet or bond interface to use as the bridge port. The same interface is used on every targeted node.')}
                          </HelperTextItem>
                        </HelperText>
                      </FormHelperText>
                    </FormGroup>

                    {/* VLAN Tagging */}
                    <FormGroup label={t('VLAN Tagging')} fieldId="netbridge-vlan">
                      <Checkbox
                        id="netbridge-vlan-enable"
                        label={t('Tag VLAN before bridge')}
                        isChecked={enableVlan}
                        onChange={(_event, checked) => setEnableVlan(Boolean(checked))}
                      />
                      {enableVlan && (
                        <div style={{ marginTop: '8px' }}>
                          <NumberInput
                            id="netbridge-vlan-id"
                            value={vlanId ? parseInt(vlanId, 10) : undefined}
                            min={1}
                            max={4094}
                            onMinus={() => setVlanId(String(Math.max(1, (parseInt(vlanId, 10) || 1) - 1)))}
                            onPlus={() => setVlanId(String(Math.min(4094, (parseInt(vlanId, 10) || 0) + 1)))}
                            onChange={(event) => setVlanId((event.target as HTMLInputElement).value)}
                            widthChars={6}
                          />
                          <FormHelperText>
                            <HelperText>
                              <HelperTextItem>
                                {t('VLAN ID (1–4094). Creates a sub-interface like {{example}} before the bridge.', {
                                  example: `${selectedPort || 'eth0'}.${vlanId || '100'}`,
                                })}
                              </HelperTextItem>
                            </HelperText>
                          </FormHelperText>
                        </div>
                      )}
                    </FormGroup>

                    {/* MTU */}
                    {selectedPort && (
                      <FormGroup label={t('MTU')} fieldId="netbridge-mtu">
                        {mtuApplies ? (
                          <NumberInput
                            id="netbridge-mtu"
                            value={mtu}
                            min={MTU_MIN}
                            max={MTU_MAX}
                            onMinus={() => setMtuOverride(Math.max(MTU_MIN, mtu - 100))}
                            onPlus={() => setMtuOverride(Math.min(MTU_MAX, mtu + 100))}
                            onChange={(event) => {
                              const val = parseInt((event.target as HTMLInputElement).value, 10);
                              setMtuOverride(isNaN(val) ? undefined : val);
                            }}
                            widthChars={6}
                          />
                        ) : null}
                        <FormHelperText>
                          <HelperText>
                            {!mtuApplies ? (
                              <HelperTextItem>
                                {t('OVS bridges use the MTU of their port ({{limit}}). Set the MTU of each network on it in Network VLAN (OVN localnet).', {
                                  limit: portMtu.limit ? String(portMtu.limit) : '—',
                                })}
                              </HelperTextItem>
                            ) : jumboSupport(portMtu.limit) === 'unknown' ? (
                              <HelperTextItem>
                                {t('NMState reports no MTU for {{port}}; 1500 is the safe default.', { port: selectedPort })}
                              </HelperTextItem>
                            ) : jumboSupport(portMtu.limit) === 'full' ? (
                              <HelperTextItem variant={mtu === suggestedMtu ? 'success' : 'default'}>
                                {t('{{port}} runs at MTU {{limit}} on every targeted node, so jumbo frames (9000) are suggested.', {
                                  port: selectedPort,
                                  limit: String(portMtu.limit),
                                })}
                              </HelperTextItem>
                            ) : jumboSupport(portMtu.limit) === 'partial' ? (
                              <HelperTextItem variant={mtu === suggestedMtu ? 'success' : 'default'}>
                                {t('Jumbo frames up to MTU {{limit}}: {{port}} runs below 9000 on {{nodes}}, so {{limit}} is suggested. This tool does not change NIC settings; raise the NIC MTU first to use 9000.', {
                                  port: selectedPort,
                                  limit: String(portMtu.limit),
                                  nodes: portMtu.lowNodes.join(', '),
                                })}
                              </HelperTextItem>
                            ) : (
                              <HelperTextItem variant="warning">
                                {t('Jumbo frames are not available: {{port}} runs at MTU {{limit}} on {{nodes}}. This tool does not change NIC settings; raise the NIC MTU first to use 9000.', {
                                  port: selectedPort,
                                  limit: String(portMtu.limit),
                                  nodes: portMtu.lowNodes.join(', '),
                                })}
                              </HelperTextItem>
                            )}
                            {mtuApplies && (
                              <HelperTextItem>
                                {t('Pods and VMs get this MTU only when their network sets it too: use the same MTU in Network VLAN.')}
                              </HelperTextItem>
                            )}
                          </HelperText>
                        </FormHelperText>
                      </FormGroup>
                    )}

                    {/* Bridge Name */}
                    <FormGroup label={t('Bridge Name')} fieldId="netbridge-name" isRequired>
                      <TextInput
                        id="netbridge-name"
                        value={bridgeName}
                        onChange={(_event, value) => {
                          setBridgeName(value);
                          setBridgeNameManual(true);
                          clearCreated();
                        }}
                        maxLength={15}
                      />
                      <FormHelperText>
                        <HelperText>
                          <HelperTextItem>{t('Linux interface name, up to 15 characters.')}</HelperTextItem>
                        </HelperText>
                      </FormHelperText>
                    </FormGroup>

                    {/* Bridge Options */}
                    <FormGroup label={t('Bridge Options')} fieldId="netbridge-options">
                      <Checkbox
                        id="netbridge-stp"
                        label={t('STP enabled')}
                        isChecked={stpEnabled}
                        onChange={(_event, checked) => setStpEnabled(Boolean(checked))}
                      />
                      {bridgeType === 'ovs-bridge' && (
                        <>
                          <Checkbox
                            id="netbridge-mcast-snooping"
                            label={t('Multicast Snooping')}
                            isChecked={mcastSnooping}
                            onChange={(_event, checked) => setMcastSnooping(Boolean(checked))}
                          />
                          <Checkbox
                            id="netbridge-extra-patch-ports"
                            label={t('Allow Extra Patch Ports')}
                            isChecked={allowExtraPatchPorts}
                            onChange={(_event, checked) => setAllowExtraPatchPorts(Boolean(checked))}
                          />
                        </>
                      )}
                    </FormGroup>

                    {/* OVN Bridge Mappings (OVS only) */}
                    {bridgeType === 'ovs-bridge' && (
                      <FormGroup label={t('OVN Bridge Mappings')} fieldId="netbridge-ovn-mappings" isRequired>
                        {ovnMappings.map((mapping, idx) => (
                          <div key={idx} className="netbridge-ovn-mapping-row">
                            <TextInput
                              aria-label={t('Localnet name')}
                              placeholder={t('localnet name')}
                              validated={
                                ovnMappingIssues.some((i) => mapping.localnet.trim() && i.values?.localnet === mapping.localnet.trim())
                                  ? 'error'
                                  : 'default'
                              }
                              value={mapping.localnet}
                              onChange={(_event, value) => {
                                const updated = [...ovnMappings];
                                updated[idx] = { ...updated[idx], localnet: value };
                                setOvnMappings(updated);
                              }}
                            />
                            <TextInput
                              aria-label={t('Bridge name')}
                              value={mapping.bridge}
                              isDisabled
                            />
                            {ovnMappings.length > 1 && (
                              <Button
                                variant="plain"
                                aria-label={t('Remove mapping')}
                                onClick={() => setOvnMappings(ovnMappings.filter((_, i) => i !== idx))}
                                icon={<MinusCircleIcon />}
                              />
                            )}
                          </div>
                        ))}
                        <Button
                          variant="link"
                          icon={<PlusCircleIcon />}
                          onClick={() => setOvnMappings([...ovnMappings, { localnet: '', bridge: bridgeName }])}
                        >
                          {t('Add mapping')}
                        </Button>
                        <FormHelperText>
                          <HelperText>
                            <HelperTextItem>
                              {t('Map localnet names to this OVS bridge for OVN networking. At least one mapping is required. Use a new name: physnet (the cluster network) and localnets already mapped on the targeted nodes are refused.')}
                            </HelperTextItem>
                          </HelperText>
                        </FormHelperText>
                      </FormGroup>
                    )}

                    {/* IPv4 */}
                    <FormGroup label={t('IPv4')} fieldId="netbridge-ipv4" role="radiogroup">
                      <Radio
                        id="netbridge-ipv4-none"
                        name="netbridge-ipv4"
                        label={t('L2 only (no IP)')}
                        isChecked={ipv4Mode === 'none'}
                        onChange={() => setIpv4Mode('none')}
                      />
                      <Radio
                        id="netbridge-ipv4-dhcp"
                        name="netbridge-ipv4"
                        label={t('DHCP')}
                        isChecked={ipv4Mode === 'dhcp'}
                        onChange={() => setIpv4Mode('dhcp')}
                      />
                      <Radio
                        id="netbridge-ipv4-static"
                        name="netbridge-ipv4"
                        label={t('Static')}
                        isChecked={ipv4Mode === 'static'}
                        onChange={() => setIpv4Mode('static')}
                      />
                      <FormHelperText>
                        <HelperText>
                          <HelperTextItem>
                            {t('Create a bridge without an IP address. Attach IPs later with a NAD or a follow-up policy.')}
                          </HelperTextItem>
                        </HelperText>
                      </FormHelperText>
                    </FormGroup>

                    {ipv4Mode === 'static' && (
                      <>
                        <FormGroup label={t('IP addresses')} fieldId="netbridge-ip" isRequired>
                          {targetNodeNames.length === 0 ? (
                            <HelperText>
                              <HelperTextItem>{t('Select nodes to assign addresses.')}</HelperTextItem>
                            </HelperText>
                          ) : (
                            <>
                              <Table aria-label={t('IP addresses')} variant="compact">
                                <Thead>
                                  <Tr>
                                    <Th>{t('Node')}</Th>
                                    <Th>{t('IPv4 address')}</Th>
                                  </Tr>
                                </Thead>
                                <Tbody>
                                  {targetNodeNames.map((nodeName, i) => (
                                    <Tr key={nodeName}>
                                      <Td dataLabel={t('Node')}>{nodeName}</Td>
                                      <Td dataLabel={t('IPv4 address')}>
                                        <TextInput
                                          id={i === 0 ? 'netbridge-ip' : `netbridge-ip-${nodeName}`}
                                          aria-label={t('IPv4 address for {{node}}', { node: nodeName })}
                                          value={nodeAddresses[nodeName] || ''}
                                          onChange={(_event, value) => setNodeAddress(nodeName, value)}
                                          placeholder="192.168.1.10"
                                        />
                                      </Td>
                                    </Tr>
                                  ))}
                                </Tbody>
                              </Table>
                              {targetNodeNames.length > 1 && (
                                <Button
                                  variant="link"
                                  isInline
                                  onClick={fillAddresses}
                                  isDisabled={!isIpv4(nodeAddresses[targetNodeNames[0]])}
                                >
                                  {t('Fill the other nodes sequentially from the first address')}
                                </Button>
                              )}
                            </>
                          )}
                        </FormGroup>
                        <FormGroup label={t('Prefix Length')} fieldId="netbridge-prefix" isRequired>
                          <TextInput
                            id="netbridge-prefix"
                            value={prefixLength}
                            onChange={(_event, value) => setPrefixLength(value)}
                            type="number"
                          />
                        </FormGroup>
                        <FormGroup label={t('Gateway')} fieldId="netbridge-gw">
                          <TextInput
                            id="netbridge-gw"
                            value={gateway}
                            onChange={(_event, value) => setGateway(value)}
                            placeholder="192.168.1.1"
                          />
                          <FormHelperText>
                            <HelperText>
                              <HelperTextItem>{t('Optional default gateway')}</HelperTextItem>
                            </HelperText>
                          </FormHelperText>
                        </FormGroup>
                      </>
                    )}
                  </Form>
                </CardBody>
              </Card>
            </StackItem>
          )}

          {showBridgeForm && !selectedFingerprint && selectedMcpNames.length === 0 && (
            <StackItem>
              <Alert variant="info" title={t('Select a MachineConfigPool')} isInline>
                {t('Choose one or more pools with identical NICs to see the bridge configuration.')}
              </Alert>
            </StackItem>
          )}

          {/* Section D: Review + Create */}
          {showBridgeForm && (
            <StackItem>
              <Card>
                <CardTitle>
                  <Title headingLevel="h2">{t('Review')}</Title>
                </CardTitle>
                <CardBody>
                  <Stack hasGutter>
                    {plan.warnings.map((w) => (
                      <StackItem key={w.key + JSON.stringify(w.values || {})}>
                        <Alert variant="warning" title={t('Warning')} isInline>
                          {t(w.key, w.values)}
                        </Alert>
                      </StackItem>
                    ))}
                    {portShares.length > 0 && createdNames.length === 0 && (
                      <StackItem>
                        <Alert
                          variant="danger"
                          isInline
                          title={t('{{port}} is shared with other networks', { port: selectedPort })}
                        >
                          <Stack hasGutter>
                            <StackItem>
                              {t('Adding a NIC to a bridge (and removing it later) makes NetworkManager re-activate it on every node. Everything on top of it goes down and is rebuilt: its VLAN interfaces, the cluster network if br-ex uses it, and the macvlan/ipvlan interfaces of pods, which do not come back until those pods restart. With ODF on Multus this takes Ceph down.')}
                            </StackItem>
                            <StackItem>
                              <DescriptionList isCompact isHorizontal>
                                {portShareSummary.vlanChildren.length > 0 && (
                                  <DescriptionListGroup>
                                    <DescriptionListTerm>{t('VLAN interfaces')}</DescriptionListTerm>
                                    <DescriptionListDescription>{portShareSummary.vlanChildren.join(', ')}</DescriptionListDescription>
                                  </DescriptionListGroup>
                                )}
                                {portShareSummary.brExNodes.length > 0 && (
                                  <DescriptionListGroup>
                                    <DescriptionListTerm>{t('Cluster network (br-ex)')}</DescriptionListTerm>
                                    <DescriptionListDescription>{portShareSummary.brExNodes.join(', ')}</DescriptionListDescription>
                                  </DescriptionListGroup>
                                )}
                                {portShareSummary.nads.length > 0 && (
                                  <DescriptionListGroup>
                                    <DescriptionListTerm>{t('Pod networks')}</DescriptionListTerm>
                                    <DescriptionListDescription>{portShareSummary.nads.join(', ')}</DescriptionListDescription>
                                  </DescriptionListGroup>
                                )}
                              </DescriptionList>
                            </StackItem>
                            <StackItem>
                              {t('Recommended: put the bridge on a VLAN interface ({{example}}). Only that new interface is created; {{port}} and everything on it stay untouched.', {
                                example: `${selectedPort}.<VLAN ID>`,
                                port: selectedPort,
                              })}
                            </StackItem>
                            <StackItem>
                              <Button variant="primary" onClick={() => setEnableVlan(true)}>
                                {t('Use a VLAN interface instead')}
                              </Button>
                            </StackItem>
                            {!wholeNicBlocked && (
                              <StackItem>
                                <Checkbox
                                  id="netbridge-allow-shared-port"
                                  isChecked={allowSharedPort}
                                  onChange={(_e, checked) => setAllowSharedPort(Boolean(checked))}
                                  label={t('Bridge the whole NIC anyway. I understand the networks listed above go down on each node while it is applied, and the affected pods must be restarted afterwards.')}
                                />
                              </StackItem>
                            )}
                          </Stack>
                        </Alert>
                      </StackItem>
                    )}
                    {createdNames.length === 0 &&
                      plan.issues.filter((issue) => issue.key !== '{{port}} also carries other networks. Use a VLAN interface for the bridge, or confirm bridging the whole NIC below.').map((issue) => (
                        <StackItem key={issue.key + JSON.stringify(issue.values || {})}>
                          <Alert variant="danger" isInline title={t(issue.key, issue.values)} />
                        </StackItem>
                      ))}

                    <StackItem>
                      <DescriptionList isHorizontal columnModifier={{ default: '2Col' }}>
                        <DescriptionListGroup>
                          <DescriptionListTerm>{t('Pools')}</DescriptionListTerm>
                          <DescriptionListDescription>
                            {selectedMcpNames.length > 0 ? selectedMcpNames.join(', ') : '—'}
                          </DescriptionListDescription>
                        </DescriptionListGroup>
                        <DescriptionListGroup>
                          <DescriptionListTerm>{t('Target nodes')}</DescriptionListTerm>
                          <DescriptionListDescription>
                            {plan.targetNodeNames.length > 0
                              ? `${plan.targetNodeNames.length}: ${plan.targetNodeNames.join(', ')}`
                              : '—'}
                          </DescriptionListDescription>
                        </DescriptionListGroup>
                        <DescriptionListGroup>
                          <DescriptionListTerm>{t('Bridge Type')}</DescriptionListTerm>
                          <DescriptionListDescription>
                            {bridgeType === 'ovs-bridge' ? t('OVS Bridge') : t('Linux Bridge')}
                          </DescriptionListDescription>
                        </DescriptionListGroup>
                        <DescriptionListGroup>
                          <DescriptionListTerm>{t('Bridge Name')}</DescriptionListTerm>
                          <DescriptionListDescription>{bridgeName || '—'}</DescriptionListDescription>
                        </DescriptionListGroup>
                        <DescriptionListGroup>
                          <DescriptionListTerm>{t('Port')}</DescriptionListTerm>
                          <DescriptionListDescription>{selectedPort || '—'}</DescriptionListDescription>
                        </DescriptionListGroup>
                        {enableVlan && vlanId && (
                          <DescriptionListGroup>
                            <DescriptionListTerm>{t('VLAN ID')}</DescriptionListTerm>
                            <DescriptionListDescription>{vlanId}</DescriptionListDescription>
                          </DescriptionListGroup>
                        )}
                        {mtuApplies && selectedPort && (
                          <DescriptionListGroup>
                            <DescriptionListTerm>{t('MTU')}</DescriptionListTerm>
                            <DescriptionListDescription>{String(mtu)}</DescriptionListDescription>
                          </DescriptionListGroup>
                        )}
                        <DescriptionListGroup>
                          <DescriptionListTerm>{t('IPv4')}</DescriptionListTerm>
                          <DescriptionListDescription>
                            {ipv4Mode === 'none'
                              ? t('L2 only (no IP)')
                              : ipv4Mode === 'dhcp'
                                ? t('DHCP')
                                : targetNodeNames
                                    .map((n) => `${n}: ${(nodeAddresses[n] || '').trim() || '—'}/${prefixLength}`)
                                    .join(', ')}
                          </DescriptionListDescription>
                        </DescriptionListGroup>
                        <DescriptionListGroup>
                          <DescriptionListTerm>{t('Policies to create')}</DescriptionListTerm>
                          <DescriptionListDescription>
                            {plan.policies.length > 0 ? `${plan.policies.length}` : '—'}
                          </DescriptionListDescription>
                        </DescriptionListGroup>
                      </DescriptionList>
                    </StackItem>

                    {previewYaml && (
                      <StackItem>
                        <Title headingLevel="h3">{t('YAML preview')}</Title>
                        <div className="netbridge-review-yaml">
                          <CodeBlock>
                            <CodeBlockCode>{previewYaml}</CodeBlockCode>
                          </CodeBlock>
                        </div>
                      </StackItem>
                    )}

                    {creating && createPhase && (
                      <StackItem>
                        <Alert variant="info" isInline title={createPhase} />
                      </StackItem>
                    )}

                    {createError && (
                      <StackItem>
                        <Alert variant="danger" title={t('Failed to create bridge')} isInline>
                          {createError}
                        </Alert>
                      </StackItem>
                    )}

                    {createdNames.length > 0 && !creating && (
                      <StackItem>
                        <Alert variant="success" title={t('Bridge created')} isInline>
                          <p>{t('Created {{names}}.', { names: createdNames.join(', ') })}</p>
                          {createdNames.map((name) => (
                            <div key={name}>
                              <Button variant="link" isInline component="a" href={nncpConsolePath(name)}>
                                {t('Open {{name}}', { name })}
                              </Button>
                            </div>
                          ))}
                        </Alert>
                      </StackItem>
                    )}

                    <StackItem>
                      <div className="netbridge-actions">
                        <ActionGroup>
                          <Button
                            variant="primary"
                            onClick={handleCreate}
                            isDisabled={
                              creating ||
                              createdNames.length > 0 ||
                              plan.policies.length === 0 ||
                              plan.issues.length > 0
                            }
                            isLoading={creating}
                          >
                            {creating ? t('Creating...') : t('Create')}
                          </Button>
                          {createdNames.length > 0 && !creating && (
                            <Button variant="secondary" onClick={handleCreateAnother}>
                              {t('Create another bridge')}
                            </Button>
                          )}
                          <Button variant="link" onClick={goNetworkHub}>
                            {t('Back to Network')}
                          </Button>
                        </ActionGroup>
                      </div>
                    </StackItem>
                  </Stack>
                </CardBody>
              </Card>
            </StackItem>
          )}
        </Stack>
      </PageSection>

      {/* Remove modal */}
      <Modal
        isOpen={Boolean(removeTarget)}
        onClose={(_event) => closeRemoveModal()}
        variant="small"
        aria-labelledby="netbridge-remove-title"
        aria-describedby="netbridge-remove-desc"
      >
        <ModalHeader
          title={
            removeTarget?.nncpAlreadyAbsent && !removeTarget.inNns
              ? t('Delete leftover policy')
              : t('Remove bridge')
          }
          labelId="netbridge-remove-title"
          titleIconVariant="warning"
        />
        <ModalBody id="netbridge-remove-desc">
          {removeTarget && (
            <Stack hasGutter>
              {removePlanPreview?.issues.map((issue) => (
                <StackItem key={issue.key}>
                  <Alert variant="danger" isInline title={t(issue.key, issue.values)} />
                </StackItem>
              ))}
              {removePlanPreview?.warnings.map((w) => (
                <StackItem key={w.key + JSON.stringify(w.values || {})}>
                  <Alert variant="warning" isInline title={t(w.key, w.values)} />
                </StackItem>
              ))}
              {removePlanPreview && removePlanPreview.sharedPorts.length > 0 && (
                <StackItem>
                  <Alert variant="danger" isInline title={t('This bridge uses a NIC that other networks share')}>
                    <Stack hasGutter>
                      <StackItem>
                        {t('Removing it re-activates the NIC on every node: its VLAN interfaces ({{vlans}}) go down and are rebuilt, and pods on {{nads}} lose those interfaces until they restart.', {
                          vlans: removeShareSummary.vlanChildren.join(', ') || '—',
                          nads: removeShareSummary.nads.join(', ') || '—',
                        })}
                        {removeShareSummary.brExNodes.length > 0 &&
                          ' ' + t('The cluster network (br-ex) on {{nodes}} is interrupted too.', { nodes: removeShareSummary.brExNodes.join(', ') })}
                      </StackItem>
                      <StackItem>
                        <Checkbox
                          id="netbridge-allow-shared-remove"
                          isChecked={allowSharedRemove}
                          onChange={(_e, checked) => setAllowSharedRemove(Boolean(checked))}
                          label={t('I understand. Remove it one node at a time and offer to restart the affected pods afterwards.')}
                        />
                      </StackItem>
                    </Stack>
                  </Alert>
                </StackItem>
              )}
              {removePlanPreview && removePlanPreview.cleanupInterfaces.length > 0 && (
                <StackItem>
                  {t('Also removes the VLAN interface {{names}} that Network Bridge created for this bridge.', {
                    names: removePlanPreview.cleanupInterfaces.join(', '),
                  })}
                </StackItem>
              )}
              {removePlanPreview && removePlanPreview.cleanupLocalnets.length > 0 && (
                <StackItem>
                  {t('Also removes the OVN bridge mapping {{localnets}} that Network Bridge created for this bridge.', {
                    localnets: removePlanPreview.cleanupLocalnets.join(', '),
                  })}
                </StackItem>
              )}
              <StackItem>
                {removeTarget.nncpAlreadyAbsent && !removeTarget.inNns
                  ? t('Bridge {{name}} is already absent on the nodes. Delete the leftover policy {{policies}}?', {
                      name: removeTarget.name,
                      policies: removeTarget.nncpNames.join(', ') || '—',
                    })
                  : t('This sets bridge {{name}} to absent with NMState, waits for the apply to succeed, then deletes the policy. This cannot be undone from this page.', {
                      name: removeTarget.name,
                    })}
              </StackItem>
              {removePhase && removing && (
                <StackItem>
                  <Alert variant="info" isInline title={removePhase} />
                </StackItem>
              )}
              {removePlanNotice && (
                <StackItem>
                  <Alert variant="warning" isInline title={t('Review the changes and confirm again')}>
                    {removePlanNotice}
                  </Alert>
                </StackItem>
              )}
              {removeError && (
                <StackItem>
                  <Alert variant="danger" isInline title={t('Failed to remove bridge')}>
                    {removeError}
                  </Alert>
                </StackItem>
              )}
            </Stack>
          )}
        </ModalBody>
        <ModalFooter>
          <Button
            variant="danger"
            onClick={() => removeTarget && handleRemove(removeTarget)}
            isDisabled={
              removing ||
              !removeTarget?.canRemove ||
              Boolean(removePlanPreview && removePlanPreview.issues.length > 0) ||
              Boolean(removePlanPreview && removePlanPreview.sharedPorts.length > 0 && !allowSharedRemove)
            }
            isLoading={removing}
          >
            {removing
              ? t('Removing...')
              : removeTarget?.nncpAlreadyAbsent && !removeTarget.inNns
                ? t('Delete policy')
                : t('Remove bridge')}
          </Button>
          <Button variant="link" onClick={closeRemoveModal} isDisabled={removing}>
            {t('Cancel')}
          </Button>
        </ModalFooter>
      </Modal>
    </>
  );
};

export default NetworkBridgePage;
