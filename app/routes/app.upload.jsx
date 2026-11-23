import { Form, useActionData, useLoaderData, useNavigation } from "react-router";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { readStyleSheet } from "../lib/sheet-import.server";

// LOADER = runs on the server when the page opens (like app.get in Express)
export const loader = async ({ request }) => {
  const { session } = await authenticate.admin(request);
  const styles = await prisma.premiumStyle.findMany({
    where: { shop: session.shop },
    orderBy: { createdAt: "desc" },
    take: 100,
  });
  return { styles };
};

// ACTION = runs on the server when the form is submitted (like app.post in Express)
export const action = async ({ request }) => {
  const { session } = await authenticate.admin(request);
  const form = await request.formData();
  const file = form.get("sheet");

  if (!(file instanceof File) || file.size === 0) {
    return { ok: false, message: "Choose a sheet first" };
  }
  if (file.size > 5_000_000) {
    return { ok: false, message: "The sheet must be smaller than 5 MB" };
  }

  try {
    const codes = await readStyleSheet(file);
    let added = 0;
    for (const style of codes) {
      const existing = await prisma.premiumStyle.findUnique({
        where: { shop_style: { shop: session.shop, style } },
      });
      if (!existing) {
        await prisma.premiumStyle.create({ data: { shop: session.shop, style } });
        added++;
      }
    }
    return {
      ok: true,
      message: `${codes.length} codes read · ${added} new · ${codes.length - added} already in the list`,
    };
  } catch (error) {
    return { ok: false, message: error.message };
  }
};

// The React component = what the admin sees
export default function UploadPage() {
  const { styles } = useLoaderData();
  const result = useActionData();
  const busy = useNavigation().state === "submitting";

  return (
    <s-page heading="Premium styles">
      <s-section heading="1. Upload a sheet">
        <s-paragraph>
          Upload an Excel (.xlsx) or CSV file with a column called "style", for example 101CVC.
        </s-paragraph>
        <Form method="post" encType="multipart/form-data">
          <input type="file" name="sheet" accept=".xlsx,.csv,.txt" required />{" "}
          <button type="submit" disabled={busy}>
            {busy ? "Uploading…" : "Upload sheet"}
          </button>
        </Form>
        {result && (
          <s-banner tone={result.ok ? "success" : "critical"}>{result.message}</s-banner>
        )}
      </s-section>

      <s-section heading={`2. Styles in the list (${styles.length})`}>
        <table style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead>
            <tr style={{ textAlign: "left" }}>
              <th>Style</th>
              <th>Title</th>
              <th>Status</th>
              <th>Added</th>
            </tr>
          </thead>
          <tbody>
            {styles.map((s) => (
              <tr key={s.id} style={{ borderTop: "1px solid #ddd" }}>
                <td>{s.style}</td>
                <td>{s.title || "—"}</td>
                <td>{s.status}</td>
                <td>{new Date(s.createdAt).toLocaleString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </s-section>
    </s-page>
  );
}