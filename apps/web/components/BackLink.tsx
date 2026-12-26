import { ArrowLeft } from "lucide-react";
import Link from "next/link";

export default function BackLink({ href, children }: { href: string; children: string }) {
  return (
    <Link href={href} className="group inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-leaf hover:underline">
      <ArrowLeft className="size-4 transition-transform group-hover:-translate-x-0.5" aria-hidden />{children}
    </Link>
  );
}
