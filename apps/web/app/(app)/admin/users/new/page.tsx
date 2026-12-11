import { requireRole } from "@/lib/auth";
import { PageHeader } from "@/components/ui";
import { NewUserForm } from "./new-user-form";

export const metadata = { title: "Add user" };

export default async function NewUserPage() {
  await requireRole(["admin"]);
  return (
    <>
      <PageHeader title="Add user" breadcrumbs={[{ label: "Admin" }, { label: "Users", href: "/admin/users" }, { label: "Add user" }]} />
      <NewUserForm />
    </>
  );
}
