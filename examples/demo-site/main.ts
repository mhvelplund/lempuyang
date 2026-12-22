import { startDemoSite } from "./server.js";

const site = await startDemoSite({ port: 4717 });
console.log(`Demo site at ${site.url}`);
