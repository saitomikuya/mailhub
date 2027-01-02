// Minimal loopback mailbox used only by the integration suite. No provider login.
import net from "node:net";
import { once } from "node:events";

export async function imapFixture() {
  const connections = new Set();
  const idling = new Set();
  const changes = [];
  const logins = [];
  const syntheticLogins = new Map();
  const arrivals = [];
  const stats = { peak: 0, greetingDelay: 0, empty: false };
  const raw = [
    "From: Sample <team@example.invalid>",
    "To: fixtures@example.invalid",
    "Message-ID: <one@example.invalid>",
    "Subject: Loopback mailbox",
    "Date: " + new Date().toUTCString(),
    "Content-Type: text/plain; charset=utf-8",
    "",
    "Synthetic mail",
  ].join("\r\n");
  const server = net.createServer((socket) => {
    connections.add(socket);
    arrivals.push(Date.now());
    stats.peak = Math.max(stats.peak, connections.size);
    socket.on("close", () => {
      connections.delete(socket);
      idling.delete(socket);
    });
    socket.on("error", () => socket.destroy());
    const line = (s) => socket.write(s + "\r\n");
    const capability = "IMAP4rev1 IDLE MOVE SPECIAL-USE";
    const greet = () => line("* OK [CAPABILITY " + capability + "] fixture");
    if (stats.greetingDelay) setTimeout(greet, stats.greetingDelay).unref();
    else greet();
    let buffer = "",
      idle;
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => {
      buffer += chunk;
      let end;
      while ((end = buffer.indexOf("\r\n")) >= 0) {
        const cmd = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (cmd === "DONE") {
          idling.delete(socket);
          line(idle + " OK IDLE complete");
          continue;
        }
        const [tag, command] = cmd.split(" ");
        const op = command.toUpperCase();
        if (op === "CAPABILITY") line("* CAPABILITY " + capability);
        else if (op === "LOGIN") {
          logins.push(Date.now());
          const user = cmd.match(/\buser(\d+)@example\.invalid\b/)?.[1];
          if (user) syntheticLogins.set(+user, (syntheticLogins.get(+user) ?? 0) + 1);
          if (cmd.includes("rejected-credential")) {
            line(tag + " NO [AUTHENTICATIONFAILED] invalid credential");
            continue;
          }
        } else if (op === "LIST" || op === "LSUB") {
          line('* LIST (\\HasNoChildren) "/" "INBOX"');
          if (!cmd.toUpperCase().endsWith("INBOX"))
            line('* LIST (\\HasNoChildren \\Trash) "/" "Trash"');
        } else if (op === "SELECT" || op === "EXAMINE") {
          line(stats.empty ? "* 0 EXISTS" : "* 1 EXISTS");
          line("* 0 RECENT");
          line("* FLAGS (\\Answered \\Flagged \\Deleted \\Seen \\Draft)");
          line("* OK [PERMANENTFLAGS (\\Seen \\Flagged \\Deleted)]");
          line("* OK [UIDVALIDITY 101]");
          line("* OK [UIDNEXT 2]");
        } else if (op === "IDLE") {
          idling.add(socket);
          idle = tag;
          line("+ idling");
          continue;
        } else if (op === "FETCH" || cmd.includes(" UID FETCH ")) {
          line("* 1 FETCH (UID 1 FLAGS () BODY[] {" + Buffer.byteLength(raw) + "}\r\n" + raw + ")");
        } else if (cmd.includes(" STORE ") || cmd.includes(" MOVE ")) {
          changes.push(cmd.replace(/^\S+ /, ""));
        } else if (op === "LOGOUT") {
          line("* BYE");
          line(tag + " OK logout");
          socket.end();
          continue;
        }
        line(
          tag +
            " OK " +
            (op === "SELECT" || op === "EXAMINE" ? "[READ-WRITE] " : "") +
            op +
            " done",
        );
      }
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    port: server.address().port,
    changes,
    logins,
    syntheticLogins,
    arrivals,
    stats,
    active: () => connections.size,
    idling: () => idling.size,
    close() {
      for (const socket of connections) socket.destroy();
      server.close();
    },
  };
}
