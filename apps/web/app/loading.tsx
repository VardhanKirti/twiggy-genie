import { CardSkeletons, Skeleton } from "@/components/ui";

export default function Loading() {
  return (
    <div role="status" aria-label="Loading page" className="space-y-6">
      <Skeleton className="h-10 w-2/3 max-w-md" />
      <CardSkeletons count={6} />
    </div>
  );
}
