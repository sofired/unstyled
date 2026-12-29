// Gives the runner container of a side-by-side stack the addresses the suite
// uses on a host: each port on its localhost goes to the service that publishes
// it in a normal e2e stack.
import net from "node:net";

const services = new Map([
  [3000, ["edge", 3000]],
  [8080, ["keycloak", 8080]],
  [8025, ["mailpit", 8025]],
  [4000, ["demo-app", 4000]],
  [4002, ["saml-sp", 4002]],
]);

for (const [port, [host, target]] of services) {
  net
    .createServer((client) => {
      const service = net.connect(target, host);
      client.pipe(service).pipe(client);
      client.on("error", () => service.destroy());
      service.on("error", () => client.destroy());
    })
    .listen(port);
}
