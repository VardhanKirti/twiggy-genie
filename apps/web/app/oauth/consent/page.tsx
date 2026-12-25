import { Suspense } from "react";
import ConsentForm from "@/components/ConsentForm";
export const metadata = { title: "Connect an app" };
export default function Page() { return <Suspense><ConsentForm /></Suspense>; }
