import { ButtonLink } from "@/components/ui";

export default function Forbidden() {
  return (
    <div className="mx-auto max-w-md py-10 text-center">
      <h1 className="text-2xl font-semibold">Access denied</h1>
      <p className="mt-2 text-text-muted">Your role does not have access to this page. If you need it, ask an administrator.</p>
      <div className="mt-6 flex flex-col gap-2 sm:flex-row sm:justify-center [&>a]:min-h-11 sm:[&>a]:min-h-9">
        <ButtonLink href="/dashboard">Back to dashboard</ButtonLink>
        <ButtonLink href="/cases" variant="secondary">
          Go to cases
        </ButtonLink>
      </div>
    </div>
  );
}
