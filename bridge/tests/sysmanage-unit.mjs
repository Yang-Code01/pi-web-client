/**
 * #266 本机管理：桥端纯函数的单测——不跑 PowerShell、不碰真网卡。
 *
 *   node bridge/tests/sysmanage-unit.mjs
 *
 * 只靠类型擦除：被测的 src/sysmanage.ts 没有 enum / 参数属性，Node ≥22.18 默认就能直接跑。
 * 别照抄别的测试加 --experimental-transform-types：Node 26 起这个参数已删除，会直接报 bad option；
 * Node 22–25 上加不加都行。
 */
import assert from "node:assert/strict";
import { normalizeAdapters, normalizeNodeInterfaces, normalizeWinnat } from "../src/sysmanage.ts";

// ------------------------------------------------- ① 网卡合并

const adapters = normalizeAdapters(
  [
    {
      InterfaceIndex: 15,
      NetConnectionID: "Ethernet",
      Description: "Intel(R) Ethernet",
      MACAddress: "aa:bb:cc:dd:ee:ff",
      GUID: "{G-15}",
      NetConnectionStatus: 2,
    },
    {
      InterfaceIndex: 19,
      NetConnectionID: "vSwitch",
      Description: "Hyper-V",
      MACAddress: "00:15:5d:00:00:01",
      GUID: "{G-19}",
      NetConnectionStatus: 7,
    },
    { InterfaceIndex: 99, NetConnectionID: null, Description: "hidden", GUID: "{G-99}", NetConnectionStatus: 2 },
  ],
  [
    {
      InterfaceIndex: 15,
      IPAddress: ["10.6.2.241", "fe80::1"],
      IPSubnet: ["255.255.252.0", "64"],
      DefaultIPGateway: ["10.6.1.1"],
      DNSServerSearchOrder: ["223.5.5.5"],
      DHCPEnabled: false,
      IPConnectionMetric: 10,
    },
    {
      InterfaceIndex: 19,
      IPAddress: ["172.22.224.1"],
      IPSubnet: ["255.255.240.0"],
      DefaultIPGateway: ["172.22.224.1"],
      DNSServerSearchOrder: [],
      DHCPEnabled: false,
      IPConnectionMetric: 1,
    },
  ],
);

assert.equal(adapters.length, 2, "NetConnectionID 为空的隐藏适配器不要");
assert.equal(adapters[0].name, "Ethernet", "有默认路由的排第一");
assert.equal(adapters[0].default, true);
assert.equal(adapters[0].mask.length, 1, "IPSubnet 里的 IPv6 前缀长度 64 不能当掩码");
assert.equal(adapters[0].mask[0], "255.255.252.0");
assert.deepEqual(adapters[0].ipv4, ["10.6.2.241"], "只留 IPv4");
assert.equal(adapters[0].mac, "AA:BB:CC:DD:EE:FF", "MAC 转大写");
assert.equal(adapters[0].status, "up");
assert.equal(adapters[1].status, "disconnected");
assert.equal(adapters[1].default, false, "断开的网卡即使 metric 更小也不能当默认路由");

// ------------------------------------------------- ② 非 Windows 网卡

const nodeAdapters = normalizeNodeInterfaces([
  [
    "en0",
    [
      {
        address: "192.168.1.5",
        netmask: "255.255.255.0",
        family: "IPv4",
        mac: "aa:bb:cc:dd:ee:ff",
        internal: false,
        cidr: "192.168.1.5/24",
        scopeid: 0,
      },
      {
        address: "fe80::1",
        netmask: "ffff:ffff:ffff:ffff::",
        family: "IPv6",
        mac: "aa:bb:cc:dd:ee:ff",
        internal: false,
        cidr: "fe80::1/64",
        scopeid: 1,
      },
    ],
  ],
  [
    "lo0",
    [
      {
        address: "127.0.0.1",
        netmask: "255.0.0.0",
        family: "IPv4",
        mac: "00:00:00:00:00:00",
        internal: true,
        cidr: "127.0.0.1/8",
        scopeid: 0,
      },
    ],
  ],
  ["empty", undefined],
]);
assert.deepEqual(
  nodeAdapters.map((a) => a.name),
  ["en0", "lo0"],
  "按名称排序，跳过没有地址的接口",
);
assert.deepEqual(nodeAdapters[0].ipv4, ["192.168.1.5"], "只收 IPv4");
assert.deepEqual(nodeAdapters[0].mask, ["255.255.255.0"], "保留掩码");
assert.equal(nodeAdapters[0].mac, "aa:bb:cc:dd:ee:ff", "保留 MAC");
assert.equal(nodeAdapters[0].status, "up");
assert.equal(nodeAdapters[0].dhcp, false, "非 Windows 不猜 DHCP");
assert.equal(nodeAdapters[1].mac, "", "全零 MAC 不显示");
assert.equal(nodeAdapters[1].status, "up");

// ------------------------------------------------- WinNAT 状态

assert.deepEqual(normalizeWinnat({ status: "Running", start: "Manual" }), { status: "Running", start: "Manual" });
assert.deepEqual(normalizeWinnat({ status: "Stopped" }), { status: "Stopped", start: "" }, "缺启动类型就空串");
assert.equal(normalizeWinnat(null), null, "没有 winnat 服务 → null");
assert.equal(normalizeWinnat({ status: 4 }), null, "枚举数字不收（脚本必须转字符串）");

console.log(`sysmanage-unit: ok — ${adapters.length} 张网卡 / ${nodeAdapters.length} 张 Node 网卡`);
