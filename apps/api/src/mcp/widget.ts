/**
 * MCP Apps view (io.modelcontextprotocol/ui, spec 2026-01-26): the cart, the safety receipt and the order, drawn
 * inside assistants that support it. Self-contained, no network, no libraries, and read-only: it cannot call a tool,
 * so it can never change the cart or place an order. All catalogue text is written with textContent, never as HTML.
 */
export const WIDGET_URI = "ui://twiggy/order.html";
export const WIDGET_MIME = "text/html;profile=mcp-app";
/** Tools whose result the view can draw. */
export const WIDGET_TOOLS: ReadonlySet<string> = new Set(["add_to_cart", "update_cart_item", "remove_from_cart", "replace_cart_item", "view_cart", "preview_order", "place_order", "track_order"]);

export const WIDGET_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Twiggy Genie order</title>
<style>
:root{color-scheme:light dark;--fg:light-dark(#1c1b1a,#f3f1ee);--muted:light-dark(#66625c,#b4afa8);--line:light-dark(#e4e0da,#3a3733);--ok:light-dark(#0f6b3c,#6fd09a);--warn:light-dark(#8a4b00,#ffc37a)}
:root[data-theme=light]{color-scheme:light}:root[data-theme=dark]{color-scheme:dark}
body{margin:0;padding:12px;font:14px/1.45 var(--font-sans,system-ui,sans-serif);color:var(--color-text-primary,var(--fg));background:transparent}
h1{font-size:15px;margin:0 0 8px}ul{list-style:none;margin:0;padding:0}li{display:flex;justify-content:space-between;gap:12px;padding:4px 0;border-bottom:1px solid var(--line)}
.total{display:flex;justify-content:space-between;font-weight:700;padding:8px 0 4px}.muted{color:var(--muted);font-size:12px}
.checks{margin:8px 0;padding:8px;border:1px solid var(--line);border-radius:8px}.checks li{border:0;padding:2px 0;justify-content:flex-start}.ok{color:var(--ok)}.warn{color:var(--warn)}
</style></head><body><main id="root" aria-live="polite"><p class="muted">Waiting for your cart…</p></main>
<script>
(function(){
  var root=document.getElementById("root");
  function el(tag,text,cls){var n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n}
  function send(m){m.jsonrpc="2.0";window.parent.postMessage(m,"*")}
  function inr(v){return "₹"+Number(v).toLocaleString("en-IN")}
  function size(){send({method:"ui/notifications/size-changed",params:{width:document.documentElement.scrollWidth,height:document.documentElement.scrollHeight}})}
  function theme(c){if(c&&c.theme)document.documentElement.setAttribute("data-theme",c.theme);var v=c&&c.styles&&c.styles.variables;if(v)for(var k in v)if(v[k])document.documentElement.style.setProperty(k,v[k])}
  function row(list,left,right,cls){var li=el("li",undefined,cls);li.appendChild(el("span",left));if(right!==undefined)li.appendChild(el("span",right));list.appendChild(li)}
  function lines(items){var u=el("ul");items.forEach(function(i){row(u,i.quantity+" × "+i.name,inr(i.line_total_inr!==undefined?i.line_total_inr:i.unit_price_inr*i.quantity))});return u}
  function total(v){var d=el("div",undefined,"total");d.appendChild(el("span","Total"));d.appendChild(el("span",inr(v)));return d}
  function receipt(r){
    var box=el("ul",undefined,"checks"),a=r.allergens||{},b=r.budget||{};
    row(box,"✓ Diet: "+(r.diet&&r.diet.required),undefined,"ok");
    row(box,"✓ Allergens avoided: "+((a.avoiding||[]).join(", ").replace(/_/g," ")||"none listed"),undefined,"ok");
    if(a.note)row(box,"✓ "+a.note,undefined,"ok");
    row(box,"✓ Restaurant open and price checked",undefined,"ok");
    if(b.request_cap_inr)row(box,"✓ Within your budget of "+inr(b.request_cap_inr),undefined,"ok");
    if(b.default_budget_exceeded)row(box,"! Over your usual budget of "+inr(b.default_budget_inr),undefined,"warn");
    return box
  }
  function draw(d){
    root.textContent="";
    var name=d.restaurant&&d.restaurant.name;
    if(d.order_id){
      root.appendChild(el("h1","Order "+String(d.status).replace(/_/g," ").toLowerCase()+" · "+name));
      root.appendChild(lines(d.items));root.appendChild(total(d.total_inr));
      root.appendChild(el("p",(d.minutes_remaining>0?"About "+d.minutes_remaining+" minutes left. ":"")+"Simulated delivery and payment.","muted"));
    }else if(d.confirmation_id){
      root.appendChild(el("h1","Check your order · "+name));
      root.appendChild(lines(d.items));root.appendChild(total(d.total_inr));root.appendChild(receipt(d.safety_receipt||{}));
      if((d.requires_acknowledgement||[]).indexOf("high_value")>=0)root.appendChild(el("p","This order is above ₹2,000 and needs a second yes.","warn"));
      root.appendChild(el("p","Nothing is ordered yet. Tell the assistant yes to place it. "+((d.safety_receipt||{}).disclaimer||""),"muted"));
    }else if(d.items){
      root.appendChild(el("h1",d.items.length?"Your cart · "+name:"Your cart is empty"));
      if(d.items.length){root.appendChild(lines(d.items));root.appendChild(total(d.total_inr))}
      (d.issues||[]).forEach(function(i){if(i.code!=="EMPTY_CART")root.appendChild(el("p","! "+i.message,"warn"))});
      if(d.eta)root.appendChild(el("p","About "+d.eta.minutes+" minutes (simulated).","muted"));
    }
    size()
  }
  window.addEventListener("message",function(e){
    if(e.source!==window.parent)return;
    var m=e.data;if(!m||m.jsonrpc!=="2.0")return;
    if(m.id===1&&m.result){theme(m.result.hostContext);send({method:"ui/notifications/initialized",params:{}});size();return}
    if(m.method==="ui/notifications/tool-result"){var r=m.params||{};if(r.isError){root.textContent="";root.appendChild(el("p","That did not go through. The assistant will explain why.","warn"));size()}else if(r.structuredContent)draw(r.structuredContent);return}
    if(m.method==="ui/notifications/host-context-changed"){theme(m.params);return}
    if(m.method==="ui/resource-teardown"&&m.id!==undefined)send({id:m.id,result:{}})
  });
  send({id:1,method:"ui/initialize",params:{appInfo:{name:"twiggy-genie-order",version:"1.0.0"},appCapabilities:{},protocolVersion:"2026-01-26"}});
})();
</script></body></html>`;
