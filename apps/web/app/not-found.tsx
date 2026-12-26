import { Compass } from "lucide-react";
import Link from "next/link";
import { Button, Empty } from "@/components/ui";

export default function NotFound() {
  return <Empty icon={<Compass />} title="That page isn't on the menu" action={<Link href="/"><Button>Browse restaurants</Button></Link>}>The link may be old or mistyped.</Empty>;
}
