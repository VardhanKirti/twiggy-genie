"use client";
import { TriangleAlert } from "lucide-react";
import Link from "next/link";
import { Button, Empty } from "@/components/ui";

export default function ErrorScreen({ retry }: { error: Error; retry: () => void }) {
  return (
    <Empty icon={<TriangleAlert />} title="Something went wrong on this page"
      action={<div className="flex flex-wrap justify-center gap-2"><Button onClick={() => retry()}>Try again</Button><Link href="/"><Button variant="secondary">Home</Button></Link></div>}>
      Check your cart and order history before repeating anything you were doing.
    </Empty>
  );
}
