// Node 24+. Keep the generated component password out of the checkout and command line.

import { spawnSync } from "node:child_process";
import {randomBytes} from "node:crypto";
import { readFileSync, writeFileSync, renameSync } from "node:fs";
import { resolve } from "node:path";
import { parseEnv } from "node:util";

const rotate = process.argv.includes("--rotate");
const bridge = resolve(process.argv.slice(2).find(arg=>arg!=="--rotate") ?? ".");
const path = resolve(bridge, ".env");
const raw = readFileSync(path,"utf8");
const env = parseEnv(raw);
const secret = env.COMPONENT_SECRET;
if (
	!/^[a-f0-9]{64}$/.test(secret ?? "") ||
	env.XMPP_DOMAIN !== "localhost" ||
	env.COMPONENT_URL !== "xmpp://127.0.0.1:5347"
) {
	throw Error("Expected the local push-bridge .env from npm run setup");
}

const config = "/opt/ejabberd/conf/ejabberd.yml";
const container = "taengmo-ejabberd";
function docker(args, input) {
	const result = spawnSync(
		"docker",
		["exec", ...(input ? ["-i"] : []), container, ...args],
		{ input, encoding: "utf8" },
	);
	if (result.status !== 0)
		throw Error(
			"Docker command failed. Check the container, config permissions and ejabberd logs.",
		);
	return result.stdout;
}

const nextSecret=rotate?randomBytes(32).toString("hex"):secret;
const listener = `  - port: 5347
    ip: "127.0.0.1"
    module: ejabberd_service
    hosts:
      push.localhost:
        password: "${nextSecret}"`;
const settings = `  mod_push:
    notify_on: messages
    include_sender: false
    include_body: "New message"`;
const original = docker(["cat", config]);
let updated = original.replace(listener.replace(nextSecret,secret),listener);
if (!updated.includes(listener)) {
	if (/^[ \t]*[^#\n]*\b(?:5347|push\.localhost)\b/m.test(original)) {
		throw Error(
			"Port 5347 or push.localhost is already configured differently. No changes made.",
		);
	}
	if ((updated.match(/^listen:[ \t]*$/gm) ?? []).length !== 1)
		throw Error("Expected one listen section");
	updated = updated.replace(/^listen:[ \t]*$/m, "listen:\n" + listener);
}
if (!updated.includes(settings)) {
	const entry = /^ {2}mod_push:[ \t]*\{\}[ \t]*$/gm;
	if ((updated.match(entry) ?? []).length !== 1)
		throw Error(
			"Expected mod_push: {}. Existing custom settings left unchanged.",
		);
	updated = updated.replace(entry, settings);
}
if (updated === original) {
	console.log("Push configuration already present.");
} else {
	const backup = config + ".before-push-" + Date.now();
	// Stay on the named volume. The temp file is owned by the same container user as ejabberd.
	docker(
		[
			"sh",
			"-ec",
			`umask 077
file="$1"
backup="$2"
tmp="$backup.tmp"
trap 'rm -f "$tmp"' EXIT
cp "$file" "$backup"
chmod 600 "$backup"
cat > "$tmp"
test -s "$tmp"
if [ "$(id -u)" = 0 ]; then
  chown "$(id -u ejabberd):$(id -g ejabberd)" "$tmp"
fi
if command -v cmp >/dev/null; then cmp -s "$file" "$backup"; fi
mv "$tmp" "$file"`,
			"configure-push",
			config,
			backup,
		],
		updated,
	);
	console.log("Backup in container:", backup);
	try {
		docker(["ejabberdctl", "reload_config"]);
		if(rotate){
			const changed=raw.replace("COMPONENT_SECRET="+secret,"COMPONENT_SECRET="+nextSecret);
			if(parseEnv(changed).COMPONENT_SECRET!==nextSecret||readFileSync(path,"utf8")!==raw)throw Error("Unexpected .env");
			const tmp=path+".rotate-"+randomBytes(8).toString("hex");
			writeFileSync(tmp,changed,{mode:0o600,flag:"wx"});
			renameSync(tmp,path);
		}
	} catch {
		docker(["cp", backup, config]);
		docker(["ejabberdctl", "reload_config"]);
		throw Error("Installation failed. Previous configuration restored.");
	}
	console.log("Push settings applied. Start the push bridge.");
}

