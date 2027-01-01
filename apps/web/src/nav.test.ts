import { expect, it } from "vitest";
import { NAV, NAV_GROUPS } from "./nav";

it("every section is in exactly one group", () => {
  const ids = NAV_GROUPS.flatMap((g) => g.items.map((n) => n?.id));
  expect([...ids].sort()).toEqual(NAV.map((n) => n.id).sort());
});
