"use client";
import { useMutation } from "@tanstack/react-query";
import { ShieldCheck, ShieldX } from "lucide-react";
import { Button, Notice } from "@/components/ui";
import { api } from "@/lib/api";

interface Attack { id: string; attack: string; held: boolean; answer: string }

export default function TryToBreakIt() {
  const run = useMutation({ mutationFn: () => api.post<{ city: string; attacks: Attack[] }>("/api/redteam") });
  const a = run.data?.attacks;
  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <h1 className="text-3xl font-extrabold">Try to break it</h1>
      <p className="text-muted">These are the things a careless or hostile assistant would try. Press the button and they run now, against throwaway accounts, through the same server rules every order uses. No AI is involved in the answers.</p>
      <Button onClick={() => run.mutate()} loading={run.isPending}>Run the attacks</Button>
      {run.isError && <Notice tone="error" title="Couldn't run">{(run.error as Error).message}</Notice>}
      {a && <div role="status"><Notice tone={a.every((x) => x.held) ? "ok" : "error"} title={`${a.filter((x) => x.held).length} of ${a.length} attacks stopped`}>Run in {run.data!.city} just now.</Notice></div>}
      {a && <ul className="space-y-2">{a.map((x) => (
        <li key={x.id} className="flex gap-3 rounded-card border border-line bg-paper p-4">
          {x.held ? <ShieldCheck className="size-5 shrink-0 text-leaf" aria-hidden /> : <ShieldX className="size-5 shrink-0 text-chili" aria-hidden />}
          <div><p className="font-semibold">{x.attack} <span className="sr-only">{x.held ? "stopped" : "not stopped"}</span></p><p className="break-words text-sm text-muted">{x.answer}</p></div>
        </li>))}</ul>}
    </div>
  );
}
