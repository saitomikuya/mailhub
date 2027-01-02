import { it, expect } from "vitest";
import { duplicateImportRows, parseImportText } from "@/lib/import";
it("deduplicates before chunking and preserves the original row position", () => {
  const input = parseImportText(
    "a@example.com,x\nb@example.com,y\nc@example.com,c\nd@example.com,d\nA@EXAMPLE.COM,z",
  );
  expect(duplicateImportRows(input).get(4)).toEqual({ email: "a@example.com", first: 0 });
  expect(
    duplicateImportRows([...input, { email: "a@example.com", provider: "forward_virtual" }]).size,
  ).toBe(1);
});
