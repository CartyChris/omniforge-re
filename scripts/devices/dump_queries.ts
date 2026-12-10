/**
 * Print the bytes OmniForge's own encoder produces for a fixed set of mDNS queries, as JSON, so that
 * scripts/devices/mdns_fixture.py can decode them independently with dnslib and record the result.
 *   node --experimental-strip-types scripts/devices/dump_queries.ts > packages/core/test/fixtures/devices/mdns/queries.json
 */
import { encodeDnsQuery, mdnsBrowseQuery, DNS_TYPE } from "../../packages/core/src/hardware/devices/netdisco.ts";

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

const cases: { label: string; id?: number; questions: { name: string; type: number; unicastResponse?: boolean }[] }[] = [
  { label: "single PTR (QM)", questions: [{ name: "_googlecast._tcp.local", type: DNS_TYPE.PTR }] },
  { label: "single PTR with QU bit", questions: [{ name: "_airplay._tcp.local", type: DNS_TYPE.PTR, unicastResponse: true }] },
  { label: "service enumeration with id", id: 0x1234, questions: [{ name: "_services._dns-sd._udp.local", type: DNS_TYPE.PTR }] },
  {
    label: "mixed types",
    questions: [
      { name: "Living Room._airplay._tcp.local", type: DNS_TYPE.SRV },
      { name: "Living Room._airplay._tcp.local", type: DNS_TYPE.TXT, unicastResponse: true },
      { name: "living-room.local", type: DNS_TYPE.A },
      { name: "living-room.local.", type: DNS_TYPE.AAAA },
      { name: "My\\.Printer._ipp._tcp.local", type: DNS_TYPE.ANY },
      { name: "Café._http._tcp.local", type: DNS_TYPE.TXT },
    ],
  },
];

const out = cases.map((c) => ({ label: c.label, id: c.id ?? 0, questions: c.questions, hex: hex(encodeDnsQuery(c.questions, c.id)) }));
out.push({ label: "browse all MDNS_SERVICES (QU)", id: 0, questions: [], hex: hex(mdnsBrowseQuery(true)) });
process.stdout.write(JSON.stringify(out, null, 2) + "\n");
