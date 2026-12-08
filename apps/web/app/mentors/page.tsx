import { redirect } from "next/navigation";

/** Mentors is the V2 home — keep /mentors as an alias. */
export default function MentorsPage() {
  redirect("/");
}
