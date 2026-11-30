import AccountFlow from "@/components/account-flow";
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  const { token } = await searchParams;
  return (
    <AccountFlow mode="reset" token={typeof token === "string" ? token : ""} />
  );
}
