"use client";
import { useRouter } from "next/navigation";
import { TitlePicker } from "@/components/eco/social/TitlePicker";

/** Jump to any title in the lab. */
export function TitlePickLink() {
  const router = useRouter();
  return <TitlePicker label="Open a title in the lab" onPick={(t) => router.push(`/lab?title=${t.id}`)} />;
}
