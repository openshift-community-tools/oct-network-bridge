# Network Bridge (OpenShift Community Tools)

**Community project. Not officially supported by Red Hat.**

Standalone OpenShift Console plugin that creates linux-bridge and ovs-bridge interfaces on cluster nodes using NMState NodeNetworkConfigurationPolicy.

Deleting a policy does **not** remove a live bridge. **Remove** applies `state: absent` first (with the VLAN interface and OVN mapping the tool created for it), waits for NMState, then deletes the policy. The bridge that carries `br-ex` (cluster default network) cannot be removed.

- **Plugin ID:** `oct-network-bridge`
- **Version:** `1.3.1`
- **Image:** `quay.io/openshift-community-tools/oct-network-bridge:1.3.1-ocp4.22` and `:1.3.1-ocp4.21` (`<semver>-ocp<major.minor>`; always publish both minors)

Validated on OpenShift **4.22** (PatternFly 6). Open from **Community Tools → Network** after the storefront (`oct-storefront`) and this plugin are enabled.

## Supported bridge types

| Type | Description |
| --- | --- |
| Linux Bridge | Standard kernel bridge. Options: STP. |
| OVS Bridge | Open vSwitch bridge. Options: STP, Multicast Snooping, Allow Extra Patch Ports. Requires OVN bridge-mappings. |

Features:
- **MachineConfigPool targeting:** MCPs fingerprinted by physical NIC names. Only MCPs with identical NIC sets can be combined.
- **Node targeting and per-node static IPv4:** after picking pools, untick nodes to leave them out (down to a single node). Static IPv4 takes one address per selected node (shared prefix length and gateway, optional sequential fill) and creates one policy per node, pinned with `kubernetes.io/hostname`.
- **VLAN tagging:** Optional VLAN sub-interface created before the bridge.
- **OVN bridge-mappings:** Configurable localnet-to-bridge mappings for OVS bridges. `physnet` (the cluster network) and localnets already mapped on the targeted nodes are refused.
- **Protected NICs:** members of Linux or OVS bonds cannot be used; br-ex NICs, ports of another bridge and the primary default-route NIC (IPv4 or IPv6) can only carry a VLAN interface for the bridge. Bridging a whole NIC that has an IP address shows a warning: the address goes away.
- **Bridge names** cannot reuse the name of any interface on the targeted nodes (NIC, bond, VLAN, bridge) or one OpenShift networking owns (`br-ex`, `br-int`, `ovn-k8s-*`, ...).
- **Bridge inventory:** View existing linux-bridge and ovs-bridge interfaces with remove support.

## Navigation

Uses `useNavigate` from `react-router-dom-v5-compat` (React Router v6 bridge). Route: `/community-tools/network/bridge`.

```bash
yarn install
yarn build
```

Deploy: edit the image in `deploy/install.yaml`, `oc apply -f deploy/install.yaml` (only when asked), then enable `oct-network-bridge` in `consoles.operator.openshift.io/cluster` `spec.plugins` (or use the storefront **Add** action).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md): setup, `yarn verify`, testing on your own cluster, the project rules and what maintainers do at release.

Do **not** hardcode environment-specific values (VLAN IDs, CIDRs, lab bridge names, StorageClasses, hostnames). The UI reads live NMState; the user supplies the bridge config. See the guide's rule ([8.6](https://github.com/openshift-community-tools/oct-storefront/blob/main/docs/extension-standard.md#86-no-environment-hardcoding)).

## NMState

The page needs the Kubernetes NMState operator. If it is not installed, the page offers a one-click install from the cluster's operator catalogs. It reuses an existing Subscription and OperatorGroup, so it also finishes an install started from OperatorHub.
