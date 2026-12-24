import type { IQManager } from "./iq";
import { NS } from "./namespaces";

export interface DiscoIdentity {
  category: string;
  type: string;
  name: string | null;
}

export interface DiscoItem {
  jid: string;
  name: string | null;
  node: string | null;
}

export interface DiscoInfo {
  identities: DiscoIdentity[];
  features: Set<string>;
  maxFileSize: number | null;
}

function parseMaxFileSize(query: Element): number | null {
  const forms = Array.from(query.getElementsByTagNameNS(NS.DATA_FORMS, "x"));

  for (const form of forms) {
    const fields = Array.from(form.getElementsByTagNameNS(NS.DATA_FORMS, "field"));

    function getField(name: string) {
      const field = fields.find((element) => element.getAttribute("var") === name);

      return field?.getElementsByTagNameNS(NS.DATA_FORMS, "value")[0]?.textContent;
    }

    if (getField("FORM_TYPE") !== NS.UPLOAD) {
      continue;
    }

    const value = getField("max-file-size");

    if (!value) continue;

    const size = Number(value);

    if (Number.isSafeInteger(size) && size >= 0) {
      return size;
    }
  }

  return null;
}

export async function discoverInfo(iq: IQManager, to: string, node?: string): Promise<DiscoInfo> {
  const query = document.createElementNS(NS.DISCO_INFO, "query");

  if (node !== undefined) {
    query.setAttribute("node", node);
  }

  const response = await iq.request({
    type: "get",
    to,
    payload: query,
  });

  const result = response.getElementsByTagNameNS(NS.DISCO_INFO, "query")[0];

  if (!result) {
    throw new Error("Invalid disco#info response");
  }

  const identities: DiscoIdentity[] = [];
  const features = new Set<string>();

  for (const element of Array.from(result.children)) {
    if (element.namespaceURI !== NS.DISCO_INFO) {
      continue;
    }

    switch (element.localName) {
      case "identity": {
        const category = element.getAttribute("category");
        const type = element.getAttribute("type");
        const name = element.getAttribute("name");

        if (category && type) {
          identities.push({
            category,
            type,
            name,
          });
        }

        break;
      }

      case "feature": {
        const feature = element.getAttribute("var");

        if (feature) {
          features.add(feature);
        }

        break;
      }
    }
  }

  return {
    identities,
    features,
    maxFileSize: parseMaxFileSize(result),
  };
}

export async function discoverItems(iq: IQManager, to: string, node?: string): Promise<DiscoItem[]> {
  const query = document.createElementNS(NS.DISCO_ITEMS, "query");

  if (node !== undefined) {
    query.setAttribute("node", node);
  }

  const response = await iq.request({
    type: "get",
    to,
    payload: query,
  });

  const result = response.getElementsByTagNameNS(NS.DISCO_ITEMS, "query")[0];

  if (!result) {
    throw new Error("Invalid disco#items response");
  }

  const items: DiscoItem[] = [];

  for (const element of Array.from(result.children)) {
    if (element.namespaceURI !== NS.DISCO_ITEMS || element.localName !== "item") {
      continue;
    }

    const jid = element.getAttribute("jid");
    const name = element.getAttribute("name");
    const node = element.getAttribute("node");

    if (jid) {
      items.push({
        jid,
        name,
        node,
      });
    }
  }

  return items;
}
