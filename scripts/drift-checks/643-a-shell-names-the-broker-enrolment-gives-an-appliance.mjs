import { fail, pass, read, supabaseReadme } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 643. A shell names the broker enrolment gives an appliance. The Asset Interfaces Description's
// Sparkplug B interface is read where an enrolled appliance publishes, so its base is built from the
// two variables enroll-gateway hands an appliance, with enroll-gateway's default port, and its host is
// judged by the brokerPublicHost() enrolment refuses a host by. A third variable, or a second default,
// would let a shell name a broker no appliance dials. Its forms read the device's topic from
// device_sparkplug_topics, and supabase/README.md says where both come from.
// -------------------------------------------------------------------------------------------------
const PORT_READ = /Deno\.env\.get\("MQTT_PUBLIC_TLS_PORT"\) \?\? "(\d+)"/;

export default function check() {
  const shell = read('supabase/functions/_shared/aas/shell.ts').replace(/\r\n/g, '\n');
  const enrol = read('supabase/functions/enroll-gateway/index.ts').replace(/\r\n/g, '\n');
  const readme = supabaseReadme();
  const live = shell.match(/export const LIVE_ENDPOINTS: LiveEndpoints = \{([\s\S]*?)\n\};/)?.[1] ?? '';
  const builder = shell.match(/\nexport function sparkplugBrokerOf\(([\s\S]*?)\n}\n/)?.[1] ?? '';
  const wrong = [];

  if (!/sparkplugBroker: sparkplugBrokerOf\(\s*Deno\.env\.get\("MQTT_PUBLIC_HOST"\) \?\? "",\s*Deno\.env\.get\("MQTT_PUBLIC_TLS_PORT"\)/.test(live)) {
    wrong.push('LIVE_ENDPOINTS in shell.ts does not build sparkplugBroker from MQTT_PUBLIC_HOST and MQTT_PUBLIC_TLS_PORT');
  }
  if (!enrol.includes('Deno.env.get("MQTT_PUBLIC_HOST")') || !enrol.includes('brokerPublicHost()')) {
    wrong.push('enroll-gateway no longer reads MQTT_PUBLIC_HOST and judges it by brokerPublicHost(), so the two may name two brokers');
  }
  const ours = PORT_READ.exec(live)?.[1];
  const theirs = PORT_READ.exec(enrol)?.[1];
  if (!ours || ours !== theirs) {
    wrong.push(`shell.ts defaults MQTT_PUBLIC_TLS_PORT to ${ours ?? 'nothing it reads'}, and enroll-gateway to ${theirs ?? 'nothing it reads'}`);
  }
  if (!builder.includes('brokerPublicHost(host)') || !builder.includes('mqtts://')) {
    wrong.push('sparkplugBrokerOf() in shell.ts does not judge the host by brokerPublicHost() and name an mqtts:// broker, as an appliance dials it');
  }
  if (!/client\.from\("device_sparkplug_topics"\)\.select\("ddata_topic"\)/.test(shell)) {
    wrong.push('loadLiveInterfaces() does not read the device\'s topic from device_sparkplug_topics');
  }
  for (const words of ['`MQTT_PUBLIC_HOST`', '`MQTT_PUBLIC_TLS_PORT`', '`device_sparkplug_topics`', '`SparkplugB`']) {
    if (!readme.includes(words)) wrong.push(`supabase/README.md does not name ${words}`);
  }

  if (wrong.length) {
    fail(`A shell's Sparkplug B interface does not name the broker enrolment gives an appliance:\n${wrong.map((w) => `        ${w}`).join('\n')}`);
  } else {
    pass(`a shell's Sparkplug B interface is the broker enroll-gateway gives an appliance (MQTT_PUBLIC_HOST, MQTT_PUBLIC_TLS_PORT, default ${ours}), judged by brokerPublicHost(), at the topic device_sparkplug_topics names, as supabase/README.md says`);
  }
}
