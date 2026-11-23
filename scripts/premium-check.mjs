// Fetch one style's prices and stock from Premium (public data, no token)
const BASE = "https://api.premiumapparel.co.nz";
const style = "101CVC";

const prices = await (await fetch(`${BASE}/v1/prices?style=${style}`)).json();
const stock = await (await fetch(`${BASE}/v1/stock?style=${style}`)).json();

console.log("Prices data as of:", prices.as_of);
console.log("Number of SKUs:", prices.count);
console.log("First 5 prices:", prices.items?.slice(0, 5));
console.log("First 5 stock lines:", stock.items?.slice(0, 5));