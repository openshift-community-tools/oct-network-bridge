# AGENTS.md — Network Bridge (OCT extension)

This is **OpenShift Community Tools (OCT)**, a **community project**, not an official Red Hat supported product. Do not describe it as official Red Hat software.

This repository is the **Network Bridge** ConsolePlugin: create linux-bridge and ovs-bridge interfaces on cluster nodes using NMState. It is **not** the OCT storefront. Catalog hubs live in `oct-storefront`. Network Bond lives in `oct-network-bond`. Bare Metal Hosts lives in `oct-baremetal`.

## How this module fits OCT

This repository is an OCT extension. Build and release it as the guide says: **[Building an OCT extension](https://github.com/openshift-community-tools/oct-storefront/blob/main/docs/extension-standard.md)** (oct-storefront `docs/extension-standard.md`). When this file and the guide disagree, the guide wins; fix this file. The exception: released identifiers on the do-not-break list below (routes, proxy aliases, ports, Service and ServiceAccount names) stay as they are, even where they differ from the guide's conventions.

- **Shape:** plugin-only. The page does its work in the browser with the signed-in user's own permissions (console SDK); no backend, no companions.
- **Catalog entry:** oct-storefront `catalog/tools/oct-network-bridge.yaml`. After editing it, run `python3 scripts/gen-catalog.py` there; `catalog/community.yaml` is generated from the tool files and never edited by hand.
- **Current release model: module-owned bundle, since 1.3.1.** Each release publishes a digest-pinned `deploy/bundle.yaml`, rendered from `deploy/install.yaml`, at its `v<x.y.z>` tag, and the catalog rows pin it by `deployURL` and `deploySHA256`. A release needs a catalog pull request but no storefront release ("Releasing" below). The storefront's `catalog/deploy/oct-network-bridge.yaml` is frozen at 1.3.0, which the older rows still install from: never regenerate it or bump its image.

## Identifiers

| | Value |
| --- | --- |
| Plugin ID / ConsolePlugin / `package.json` `consolePlugin.name` | **`oct-network-bridge`** |
| Image | `quay.io/openshift-community-tools/oct-network-bridge:1.3.1-ocp4.22` (`<semver>-ocp<major.minor>`) |
| i18n | `plugin__oct-network-bridge` |

Display name is **Network Bridge**. No PVC or discovery sidecar.

**Current version:** `1.3.1` (package.json / consolePlugin.version).

**Shared NICs:** adding a NIC to a bridge, or removing it from one, makes NetworkManager re-activate the NIC on each node: its VLAN interfaces are torn down and rebuilt (br-ex on `bond0.<vlan>`, ODF Multus VLANs), and the macvlan/ipvlan interfaces inside pods vanish until those pods restart. `portUses()` detects VLAN children, br-ex membership and macvlan/ipvlan/host-device NADs on the NIC or its VLANs. Create blocks a shared whole-NIC port unless the user picks a VLAN interface (recommended: only the new `<nic>.<vlan>` is created) or confirms the override; a VLAN tag whose interface already exists is blocked. Remove asks for the same confirmation. After a confirmed change the page offers **Restart affected pods** (`src/utils/pod-restart.ts`: only pods on the reconfigured nodes, one at a time, Ceph mons first, waiting for each owner to be Ready). Policies written by the tool use `maxUnavailable: 1`.

**Port hard blocks** (`portBlocksForNics()` / `portBlocks()`, no override; the page plan refuses them again): a member of a Linux bond or of an OVS bond (`port[].link-aggregation.port` of an OVS bridge, whose members report the bridge as `controller`) cannot be used at all (radio disabled, "Cannot be bridged"); a NIC in the br-ex chain, a port of another bridge, or the NIC holding the node's primary (lowest-metric, main-table) default route of an IP family off br-ex cannot be bridged whole ("VLAN interface only"), but a VLAN interface on it can. Default routes come from the running routes, or the configured ones when no default route is running; an IP family without a br-ex default route is skipped when another family has one. A NIC that only has an IP address is a warning (`portAddressWarning()`): the address goes away when the NIC joins the bridge, and the tool never moves it.

**Shared node-network helpers** (`src/utils/node-net.ts`, byte-identical in `oct-network-bond`, with its test `src/utils/__tests__/node-net.test.ts`): `brExUplinkChain`, `primaryDefaultRouteInterfaces`, `nodeNetFacts` (per-node chain, primary routes and OVS bond members, computed once per node), `defaultRouteInterfaces` (any default route, both families), `nicSharedUse` (VLAN interfaces and NADs on a NIC, behind `portUses()`, from the `nadsByHostInterface` map built once per pass), `nadHostInterface`, `interfaceNames`, `isReservedInterfaceName`. The br-ex chain also walks bond members (a Linux bond's `link-aggregation.port` and an OVS bridge's `port[].link-aggregation.port`), so br-ex on an OVS bond is found even when the members report no `controller`.

**Bridge names** (`validateBridgeName()`, `collectUsedBridgeNames()`): Linux rules, not reserved for OpenShift networking (`lo`, `br-ex`, `br-int`, `br-local`, `ovs-system`, `genev_sys_*`, `ovn-k8s-*`), and not the name of any interface (any type, plus bridge ports) on a targeted node or in a policy for those nodes: a Linux bridge named like an existing NIC or bond would retype it.

**MTU:** the MTU field suggests 9000 when the selected port is at 9000 or more on every targeted node (`portMtuLimit()` from NodeNetworkState), else the port's MTU. Any port MTU above 1500 counts as jumbo-capable (`jumboSupport()`): below 9000 the text says jumbo frames work up to that MTU; only at 1500 or less does it say jumbo frames are not available. It is written to the VLAN interface and the Linux bridge; OVS bridges have no MTU (OVN localnet networks set theirs in Network VLAN). The tool never changes the NIC's MTU, so a value above the port MTU is blocked. Pods and VMs only get the larger MTU when their NAD sets it (Network VLAN does).

**NMState:** the page needs the Kubernetes NMState operator. If the `nodenetworkstates.nmstate.io` CRD is missing, it shows a one-click install (`src/components/NmstateSetup.tsx`, `src/utils/nmstate-install.ts`, kept byte-identical in bond, bridge, vlan and odf-macvlans: it reuses an existing `kubernetes-nmstate-operator` Subscription in any namespace; otherwise it creates a Subscription in `openshift-nmstate` whose catalog source and channel come from the package's PackageManifests in `openshift-marketplace` (listed with a `metadata.name` field selector and filtered by name, `redhat-operators` preferred when several catalogs carry it; `redhat-operators`/`stable` only when there is none). The Subscription's namespace gets an OperatorGroup (and, for a new install, the Namespace) only when it has none (not checked for a reused Subscription whose installed CSV has Succeeded); with more than one it stops at once with a message (TooManyOperatorGroups). Then the `NMState` instance), or **Finish NMState setup** when the operator is there but no NodeNetworkState is reported. The console SDK reports no error for a watch on a missing CRD, so detection is by the CRD itself. A watch error "Model does not exist" means NMState is missing only when the CRD is not known to exist; when the CRD is there, NMState was just installed and the page says to reload the console (`nmstateStatus()`), and the policy-list warning stays hidden.

## Architecture (short)

| Piece | Role |
| --- | --- |
| Console dynamic plugin (`src/`, `console-extensions.json`) | Bridge route only. Kubernetes API via Console SDK. |
| Plugin nginx container (`Containerfile`, `deploy/`) | Serves webpack `dist/`. ConsolePlugin **oct-network-bridge**. |

## Exposed modules

| Module | Route | Description |
| --- | --- | --- |
| `NetworkBridgePage` | `/community-tools/network/bridge` | Single-page stacked-card form: MCP selection, existing bridge inventory, bridge type (Linux/OVS) toggle, port selection, VLAN tagging, bridge options, OVN bridge mappings, IPv4, review + create. |

## What this plugin creates

- NodeNetworkConfigurationPolicy (NNCP) resources for linux-bridge and ovs-bridge
- Optional VLAN sub-interfaces (`<nic>.<vlan>`, e.g. `bond0.100`) when VLAN tagging is enabled
- OVN bridge-mappings in desiredState for OVS bridges. `validateOvnMappings()` allows only `[A-Za-z0-9_.-]`, refuses `physnet` (OVN-Kubernetes' `physnet:br-ex`) and any localnet NodeNetworkState already maps to another live bridge on the targeted nodes: NMState would move that network to the new bridge.
- Labels on every NNCP: `app.kubernetes.io/managed-by: oct-network-bridge`, `app.kubernetes.io/name: network-bridge`, `communitytools.io/extension: oct-network-bridge`

## Bridge types

| Type | NMState type | Description |
| --- | --- | --- |
| Linux Bridge | `linux-bridge` | Standard kernel bridge. Options: STP. |
| OVS Bridge | `ovs-bridge` | Open vSwitch bridge. Options: STP, Multicast Snooping, Allow Extra Patch Ports. Requires OVN bridge-mappings. |

## Bridge removal

Deleting a NodeNetworkConfigurationPolicy does **not** remove a live bridge. Remove sets the bridge to `state: absent` with NMState, waits for NNCE/NNCP SuccessfullyConfigured, then deletes the policy. For each of the tool's own policies it also sets absent the VLAN interface and OVN mappings that policy created (the policy is the record), unless another policy, a NAD or another interface uses them or the localnet now maps to another bridge. `physnet` (OVN-Kubernetes' own mapping) is never set absent, even if an older policy mapped it. Bridges without a tool policy only get the bridge set absent. **Never** absent the bridge that `br-ex` uses — that is the OVN default network and taking it absent bricks the node. The Remove dialog shows the plan made when it opens (what else is removed, warnings), so its lines stay put while the removal changes the policies; the Remove button plans again from the current state and, if that plan differs (shared NICs, what else is removed, policies patched, created or deleted: `removePlanChanged()`), shows the new plan and asks for confirmation again instead of removing. After a failed removal the dialog shows what a retry would do.

## MachineConfigPool targeting

MCPs are watched cluster-wide. `buildMcpNicGroups` fingerprints physical NIC names per pool (identical vs mixed NICs). UI checkboxes only allow combining MCPs with the same NIC fingerprint. `planNncpTargets`: one covering `nodeSelector` for compact/SNO overlap; one NNCP per MCP when disjoint; per-hostname selectors to avoid double-apply when MCPs overlap. An NNCP `nodeSelector` only takes labels, so a pool whose selector has `matchExpressions` (`selectorHasExpressions`) is never targeted by its labels (that would reach nodes outside the pool): it gets per-hostname policies, with a warning when that is the only reason (`matchExpressionsWarning()`). Remove's absent policies for bridges without a tool policy follow the same rule.

**Node targeting and per-node static IPv4** (`src/utils/node-ipv4.ts`, same file in `oct-network-bond`): the pool card lists the nodes of the selected pools, all ticked; unticked names are kept in `excludedNodeNames` so new pool members start included. When only some pool nodes are selected, when static IPv4 is chosen, or when `planNncpTargets` falls back to per-node, the page writes one NNCP per node (`perNodeTargets`: `kubernetes.io/hostname` selector, name `<bridge>-<node>`, kept unique). Static IPv4 takes one address per node with a shared prefix length and gateway; `checkNodeAddresses` blocks invalid or duplicate addresses, network/broadcast addresses, the gateway itself and addresses outside the gateway's subnet, blocks addresses NodeNetworkState already reports on another node or interface (e.g. a node's br-ex address), blocks loopback, link-local, multicast and 0.0.0.0/8 addresses, addresses inside the cluster's pod or service network, and subnets overlapping the OVN-Kubernetes internal ranges or the node's br-ex network (both br-ex entries NodeNetworkState reports, in any order). The page reads those ranges once (`clusterRangesFrom`): the OVN join, transit switch and masquerade subnets from `networks.operator.openshift.io/cluster` (`spec.defaultNetwork.ovnKubernetesConfig`, defaults when unset) and the IPv4 pod and service networks from `networks.config.openshift.io/cluster` status (no pod/service check when unreadable); and warns about addresses spread over different subnets and about a gateway (a second default route next to br-ex's). With several policies, Create applies them one after another: the next policy is created only after NMState applied the previous one, and a failure stops the rollout. NNCP names are capped at 63 characters with a hash suffix (`capPolicyName`), because nmstate labels enactments with the policy name. DHCP mode writes `DHCP_IPV4` (`auto-gateway: false`, `auto-dns: false`): the node keeps its default route and DNS on br-ex.

## OpenShift and extension versions

Two axes in the catalog: git tag **`v1.x.x`** (semver) and optional branch **`ocp-X.Y`** when PatternFly or APIs diverge. Image tags **always** `<semver>-ocp<major.minor>` (e.g. `1.0.0-ocp4.22`). Storefront Add installs the newest stable semver compatible with the cluster; Update is explicit; one ConsolePlugin name runs one version.

- Git: `main` tracks the newest supported minor (currently **4.22**). Optional `ocp-4.22`, `ocp-4.21`.
- Images: `oct-network-bridge:1.3.1-ocp4.22` and `:1.3.1-ocp4.21`. **Always publish both** OpenShift minor tags (same digest if bits match). Catalog `versions[].image` must be the combined tag.
- PatternFly 6 on 4.22; do not mix PF majors on one branch.

## Navigation (React Router v6 via v5-compat)

Uses `useNavigate` from `react-router-dom-v5-compat` (^6.30.0). Breadcrumb and "Back to Network" navigate to `/community-tools/network`. NNCP deep links use plain `href` to the console k8s resource path. Route registered at `/community-tools/network/bridge` via `console-extensions.json`.

This plugin **does not** register the Community Tools section or hubs. Open from the storefront Network hub.

## PatternFly 6

No PatternFly CSS imports. Prefix CSS `netbridge-`.

## No environment-specific hardcoding

Never bake in lab networks, StorageClasses, hostnames, or similar. Bridges, VLANs, and interfaces come from the user's form and live NMState — not from constants. See the guide's rule ([8.6](https://github.com/openshift-community-tools/oct-storefront/blob/main/docs/extension-standard.md#86-no-environment-hardcoding)).

## Catalog tile

Storefront `catalog/tools/oct-network-bridge.yaml` (run `scripts/gen-catalog.py` after editing it): `metadata.name: oct-network-bridge`, `consolePlugin: oct-network-bridge`, `spec.href: /community-tools/network/bridge` (must match `console-extensions.json`), `spec.versions[]` with semver + `openshift` and a **public combined image tag that exists**.

## Add must go Ready

Storefront **Add** can succeed while the plugin never becomes Ready (**Open** 404s). Follow **oct-storefront** `docs/extension-standard.md`: catalog `versions[].image` must be the **combined** tag `<semver>-ocp<major.minor>`, **exist**, and be **public** (no pull secret); confirm the plugin Deployment is Running. This plugin has no PVC or discovery sidecar.

## Do-not-break list

Do **not** change unless you are deliberately migrating a live cluster:

- Route `/community-tools/network/bridge`
- Bridge create/remove and NMState proxy behavior
- Plugin ID `oct-network-bridge`

## Releasing

From 1.3.1 on, Network Bridge is a **module-owned release**: this repository publishes its own install bundle, `deploy/bundle.yaml`, at its `v<version>` tag, and the storefront catalog rows point at that commit. **A release needs no storefront release:** no storefront version bump, image or tag, only a catalog pull request with the new rows. The steps follow the guide, [3.7](https://github.com/openshift-community-tools/oct-storefront/blob/main/docs/extension-standard.md#37-release-images-bundle-tag-catalog-pull-request); the storefront side is in its AGENTS.md ("Module-owned bundles").

- **The bundle:** `deploy/bundle.yaml` is generated by the storefront's `scripts/render-module-bundle.sh` from `deploy/install.yaml`. It pins every container image to `tag@sha256` (the lookup is anonymous, so it also proves the images are public). Never edit it by hand: change the manifests and render again at the next release. Between releases it stays at the last release, while `deploy/` on `main` may move ahead.
- **The rows** (one per OpenShift minor) keep the plain combined tag in `image` and add `gitRef: v<version>`, `deployURL` (the raw GitHub URL of `deploy/bundle.yaml` at the 40-hex commit the tag names), `deploySHA256` (the file's sha256) and `minStorefront: "1.7.0"`. Both rows share the bundle, so the `-ocp4.21` and `-ocp4.22` plugin tags must be the same build (the render script refuses otherwise).
- **The storefront's copy is frozen:** its `catalog/deploy/oct-network-bridge.yaml` stays at 1.3.0, which the older rows still install from. Never regenerate it or bump its image.
- **A published release never changes:** never move a tag and never change a published row; fix a mistake with a new version.
- **Module CI** (the `module-bundle` job in `.github/workflows/ci.yml`, the storefront's reusable `module-bundle.yml`; the guide's [4.1](https://github.com/openshift-community-tools/oct-storefront/blob/main/docs/extension-standard.md#41-without-a-cluster)): on every pull request it checks `deploy/` against `spec.security` in the storefront's `catalog/tools/oct-network-bridge.yaml` and the module rules, so a change beyond the declaration fails here, not in the catalog pull request. If the tool really needs more, widen `spec.security` in a storefront catalog pull request first, then rerun. On a `v*` tag it also checks the release bundle (committed, pinned, public, the tag's version, no drift from its sources) and puts its sha256 and the catalog rows in the job summary. Locally, from a storefront checkout: `yarn check-module --tool oct-network-bridge --module <this repository>` (add `--tag v<x.y.z>` with the tag checked out).

**Steps (maintainers):**

1. **Bump** the version: `package.json` in both places, the plugin image in `deploy/install.yaml`, README and this file.
2. **Publish images:** `oct-network-bridge:<version>-ocp4.22` and `-ocp4.21` on one digest, public. Never overwrite a published tag.
3. **Render** from a clean checkout (needs git, Python 3 with PyYAML and `skopeo`; no credentials):

   ```bash
   <storefront>/scripts/render-module-bundle.sh --tool oct-network-bridge --version <x.y.z> \
     deploy/install.yaml
   ```

   It writes `deploy/bundle.yaml` and prints its sha256. It never builds, pushes, commits or tags.
4. **Commit** `deploy/bundle.yaml` alone, open a pull request and squash-merge it.
5. **Tag** `v<x.y.z>` (annotated) on the squash commit and push the tag. Never create a branch with that name. Module CI runs on the tag and must pass; its summary shows the sha256 and the rows.
6. **Render again** with the same command, with `main` checked out at that commit: it prints the two catalog rows.
7. **Catalog pull request** in the storefront, from the checkout you rendered with: add the rows at the top of `versions` in `catalog/tools/oct-network-bridge.yaml` (keep the older rows), run `python3 scripts/gen-catalog.py`, `yarn security-check --strict --local-bundles`, `scripts/validate-catalog.sh` and `yarn verify` (guide, 3.7, step 7). Then a maintainer seeds the public API; clusters on storefront 1.7.0 or later see the release within their one-hour sync.

**Limits of the storefront's apply engine** for anything in the bundle: never change an existing binding's `roleRef` or a Deployment's selector, use only kinds the storefront can apply, and put nothing in a namespace a cluster may lack. On update the bundle wins, except for the guide's preserve list ([section 5](https://github.com/openshift-community-tools/oct-storefront/blob/main/docs/extension-standard.md#5-updating-an-existing-extension)); objects a release drops stay on clusters.

## Verify

```bash
yarn install
yarn verify   # ts-check, check-i18n, check-repo, test (vitest), build (same as CI)
```

`yarn check-i18n --fix` adds missing translation keys. Contributor workflow and the maintainer-only release steps: [CONTRIBUTING.md](CONTRIBUTING.md).
