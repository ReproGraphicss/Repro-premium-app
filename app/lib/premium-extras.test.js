// Run with:  node --test app/lib/premium-extras.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSizeChart, sizeChartSvg, chartSizeLabel, turnaroundText, pickCompanions } from "./premium-extras.js";

// Premium's real size_chart for style 102
const CHART_102 =
  "<table><thead><tr><th>Sizes (CM)</th><th>SM</th><th>MD</th><th>LG</th><th>XL</th><th>2X</th></tr></thead>" +
  "<tbody><tr><th>Half Chest</th><td>48</td><td>51</td><td>56</td><td>61</td><td>66</td></tr>" +
  "<tr><th>Length</th><td>51</td><td>53</td><td>56</td><td>58</td><td>61</td></tr></tbody></table>";

test("reads Premium's size chart table", () => {
  const chart = parseSizeChart(CHART_102);
  assert.equal(chart.unit, "cm");
  assert.deepEqual(chart.sizes, ["SM", "MD", "LG", "XL", "2X"]);
  assert.deepEqual(chart.rows, [
    { label: "Half Chest", values: ["48", "51", "56", "61", "66"] },
    { label: "Length", values: ["51", "53", "56", "58", "61"] },
  ]);
  assert.equal(parseSizeChart(""), null);
  assert.equal(parseSizeChart("<p>no table</p>"), null);
});

test("chart sizes are shown like the size buttons", () => {
  assert.deepEqual(["SM", "MD", "LG", "XL", "2X", "3X"].map(chartSizeLabel), ["S", "M", "L", "XL", "2XL", "3XL"]);
  assert.equal(chartSizeLabel("One Size"), "One Size");
});

test("size guide SVG: title, sizes, every measurement, safe text", () => {
  const svg = sizeChartSvg({ title: "Boxy Tee <Women's>", style: "102", chart: parseSizeChart(CHART_102) });
  assert.match(svg, /^<svg /);
  assert.match(svg, /Size Guide/);
  assert.match(svg, /centimetres/);
  for (const v of ["S", "M", "L", "XL", "2XL", "Half Chest", "Length", "48", "66", "61"]) assert.ok(svg.includes(`>${v}<`), v);
  assert.ok(svg.includes("Boxy Tee &lt;Women&#39;s&gt;")); // escaped, never raw HTML
  assert.ok(!svg.includes("±")); // no invented notes
  assert.equal(sizeChartSvg({ title: "x", chart: null }), null);
});

test("turnaround from ships_from_au", () => {
  const raw = (flags) => ({ colours: [{ sizes: flags.map((f) => ({ ships_from_au: f })) }] });
  assert.equal(turnaroundText(raw([true, true])), "Ships from Australia: allow 3 extra working days");
  assert.equal(turnaroundText(raw([false, false])), "In stock in New Zealand");
  assert.match(turnaroundText(raw([true, false])), /Most sizes in stock in New Zealand/);
  assert.equal(turnaroundText({ colours: [] }), null);
});

test("companions: same category, same brand first, never itself, max 4", () => {
  const current = { style: "102", category: "T-Shirt", brand: "American Apparel" };
  const candidates = [
    { style: "102", category: "T-Shirt", brand: "American Apparel", productId: "p102" },
    { style: "1301", category: "T-Shirt", brand: "American Apparel", productId: "p1301" },
    { style: "5001", category: "T-Shirt", brand: "Other", productId: "p5001" },
    { style: "2004CVC", category: "t-shirt", brand: "American Apparel", productId: "p2004" },
    { style: "101CVC", category: "Singlets", brand: "American Apparel", productId: "p101" },
    { style: "999", category: "T-Shirt", brand: "American Apparel", productId: null },
  ];
  assert.deepEqual(pickCompanions(current, candidates), ["p1301", "p2004", "p5001"]);
  assert.deepEqual(pickCompanions({ style: "x", category: "" }, candidates), []);
});
