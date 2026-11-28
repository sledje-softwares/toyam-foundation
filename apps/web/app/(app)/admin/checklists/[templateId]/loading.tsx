import { HeaderSkeleton, FormSkeleton } from "@/components/ui";

export default function Loading() {
  return (
    <>
      <HeaderSkeleton />
      <FormSkeleton fields={8} />
    </>
  );
}
