/** Dev CLI: tsx scripts/chat.ts <base> <diet> <city> <budget|0> <allergens,comma|-> "msg1" "msg2" ... (one conversation) */
const [base, diet, city, budget, allergens, ...msgs] = process.argv.slice(2);
const tok = (await (await fetch(`${base}/api/eval/token`, { method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ diet, city, allergens: allergens === "-" ? [] : allergens!.split(","), ...(Number(budget) ? { budget: Number(budget) } : {}) }) })).json()) as { token: string };
let conv: string | undefined;
for (const m of msgs) {
  console.log(`\n\x1b[36mYOU:\x1b[0m ${m}`);
  const r = await fetch(`${base}/api/genie/chat`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${tok.token}` }, body: JSON.stringify({ message: m, ...(conv ? { conversation_id: conv } : {}) }) });
  const dec = new TextDecoder(); let buf = ""; let text = "";
  for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) {
    buf += dec.decode(chunk, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const block = buf.slice(0, i); buf = buf.slice(i + 2);
      const ev = JSON.parse(/data: (.*)/.exec(block)![1]!);
      if (ev.type === "start") conv = ev.conversation_id;
      else if (ev.type === "route") console.log(`  [route] ${ev.route} ${JSON.stringify(ev.constraints)}`);
      else if (ev.type === "tool" && ev.status !== "start") console.log(`  [tool] ${ev.name} ${ev.status} ${ev.ms}ms ${ev.code ?? ""} ${ev.summary ?? ""}`);
      else if (ev.type === "text") text += ev.delta;
      else if (ev.type === "preview") console.log(`  [PREVIEW] ${ev.preview.restaurant.name}: ${ev.preview.items.map((x: any) => `${x.quantity}× ${x.name} (${x.dish_id})`).join(", ")} = ₹${ev.preview.total_inr} ETA ${ev.preview.eta?.minutes}m requires=${JSON.stringify(ev.preview.requires_acknowledgement)}`);
      else if (ev.type === "order") console.log(`  [ORDER] ${ev.order.order_id} ${ev.order.status} ₹${ev.order.total_inr}`);
      else if (ev.type === "cart") console.log(`  [cart] ${ev.cart.items.map((x: any) => `${x.quantity}× ${x.name}`).join(", ") || "(empty)"} ₹${ev.cart.total_inr}`);
      else if (ev.type === "candidates") console.log(`  [candidates] ${ev.results.results.length} restaurants`);
      else if (ev.type === "error") console.log(`  [ERROR] ${ev.code}: ${ev.message}`);
      else if (ev.type === "done") console.log(`  [done] ${ev.latency_ms}ms ttft=${ev.first_token_ms}ms tools=${ev.tools.join(",")} tokens=${ev.usage.map((u: any) => `${u.role}:${u.inputTokens}/${u.outputTokens}/${u.ms}ms`).join(" ")}`);
    }
  }
  console.log(`\x1b[32mGENIE:\x1b[0m ${text}`);
}
