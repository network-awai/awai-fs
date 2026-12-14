// The comparison of storage formats (AWAI-4411): storage-formats.json, as the StorageFormat and FormatFeature objects of the
// ontology, and docs/storage-formats.md made from them. `node storage-formats.mts` rewrites that file.
import { readFileSync, writeFileSync } from "node:fs";
import type { FormatFeature, StorageFormat } from "./sdk/dist/index.js";

export type StorageFormatRow = { readonly [K in keyof StorageFormat.Props]: string };
export type FormatFeatureRow = { readonly [K in keyof FormatFeature.Props]: string };
interface Source {
  readonly checkedAt: string;
  readonly formats: readonly {
    readonly formatId: string; readonly name: string; readonly category: string; readonly status: string;
    readonly features: Readonly<Record<string, { readonly state: string; readonly detail: string; readonly source: string }>>;
  }[];
}

export const CATEGORIES: Readonly<Record<string, { readonly title: string; readonly features: Readonly<Record<string, string>> }>> = {
  store: {
    title: "保存形式（ほかのファイルシステムの上に置くもの）",
    features: { encryption: "暗号化", hiddenNames: "名前を隠す", integrity: "改変の検出", history: "履歴", tagSearch: "タグ検索", compression: "圧縮", dedup: "重複の排除", sharing: "他人との共有", chunk: "区切り", license: "ライセンス", save: "保存 256 MiB", restore: "復元 256 MiB" },
  },
  filesystem: {
    title: "ファイルシステム（ディスクをフォーマットするもの）",
    features: { encryption: "暗号化", hiddenNames: "名前を隠す", dataCheck: "中身の破損検出", metadataCheck: "管理情報の破損検出", snapshots: "スナップショット", compression: "圧縮", dedup: "重複の排除", crash: "途中終了への備え", block: "区切り", os: "使える OS" },
  },
};
const MARK: Readonly<Record<string, string>> = { yes: "○", partial: "△", no: "×", unknown: "？" };
const VALUES = new Set(["chunk", "license", "save", "restore", "block", "os"]); // what is a value has no mark of its own

export function load(source: Source): { readonly formats: StorageFormatRow[]; readonly features: FormatFeatureRow[] } {
  const formats: StorageFormatRow[] = [], features: FormatFeatureRow[] = [];
  for (const { features: own, ...format } of source.formats) {
    const wanted = CATEGORIES[format.category]?.features;
    if (!wanted) throw new Error(`FORMAT_UNKNOWN_CATEGORY: ${format.formatId}`);
    if (formats.some((f) => f.formatId === format.formatId)) throw new Error(`FORMAT_DUPLICATE: ${format.formatId}`);
    if (Object.keys(own).sort().join() !== Object.keys(wanted).sort().join()) throw new Error(`FORMAT_FEATURES_INCOMPLETE: ${format.formatId}`);
    formats.push({ ...format, checkedAt: source.checkedAt });
    for (const [feature, { state, detail, source: from }] of Object.entries(own)) {
      if (!Object.hasOwn(MARK, state)) throw new Error(`FORMAT_BAD_STATE: ${format.formatId} ${feature}`);
      if (state === "unknown" && (detail || from)) throw new Error(`FORMAT_UNKNOWN_HAS_NO_VALUE: ${format.formatId} ${feature}`);
      if (VALUES.has(feature) && state !== "unknown" && !detail) throw new Error(`FORMAT_VALUE_MISSING: ${format.formatId} ${feature}`);
      features.push({ featureId: `${format.formatId}/${feature}`, formatId: format.formatId, feature, state, detail, source: from });
    }
  }
  for (const category of Object.keys(CATEGORIES)) {
    if (formats.filter((f) => f.category === category).length < 5) throw new Error(`FORMAT_TOO_FEW: ${category}`);
  }
  return { formats, features };
}

function cell({ feature, state, detail, source }: FormatFeatureRow): string {
  const mark = VALUES.has(feature) && state === "yes" ? "" : MARK[state];
  const text = [mark, detail].filter(Boolean).join(" ");
  return state === "unknown" || source ? text : `${text}†`;
}

export function render({ formats, features }: ReturnType<typeof load>): string {
  const out = [
    "# 保存形式とファイルシステムの比較", "",
    "<!-- osdk/storage-formats.json から作る。直接は書き換えない: cd osdk && node storage-formats.mts -->", "",
    `${formats[0].checkedAt} 調べ。項目は OSDK の \`StorageFormat\` と \`FormatFeature\` の定義に従う。`, "",
    "○ ある　△ 一部だけ　× ない　？ 確認できていない　† 公式資料では確かめていない（一般的な知識による）", "",
  ];
  for (const [category, { title, features: wanted }] of Object.entries(CATEGORIES)) {
    const rows = formats.filter((f) => f.category === category);
    out.push(`## ${title}`, "", `| | ${rows.map((f) => f.name).join(" | ")} |`, `| --- |${" --- |".repeat(rows.length)}`, `| 状態 | ${rows.map((f) => f.status).join(" | ")} |`);
    for (const [feature, label] of Object.entries(wanted)) {
      out.push(`| ${label} | ${rows.map((f) => cell(features.find((x) => x.featureId === `${f.formatId}/${feature}`)!)).join(" | ")} |`);
    }
    out.push("");
    if (category === "store") out.push("速さは 256 MiB のファイル 1 つを、同じ Mac で 5 回測った中央値。圧縮できないデータを使い、Cryptomator と rs-wnfs にはディスクへの書き込み完了を待たせていない。Kubo は暗号化しない。「？」は測っていない。[詳しい結果](../bench/RESULTS-20261211.md)", "");
  }
  out.push("## 読み方の注意", "",
    "- 2 つの表は役割が違うので、行をまたいで優劣を決められない。保存形式は、ファイルシステムの上のフォルダに置く。",
    "- AwaiFS は決まった大きさのファイルを専用の形式でフォーマットできる（[awai-disk-1](awai-disk-1.md)）。Finder で開くことや、本物のディスクのフォーマットはまだできない。",
    "- WNFS 向けのパック形式として、既定の CARv1（`src/awai/wnfs/pack.cljc`）と旧単一ハッシュ SHA-256 CARv2（`src/awai/fs/car.cljc`）を後方互換で維持しつつ、標準 IPLD `MultihashIndexSorted (0x0401)` 複数バケット索引（SHA-256 `0x12` + BLAKE3 `0x1e`）による Range 部分読み取りプロファイル（`src/awai/wnfs/pack_v2.cljc`）を追加実装している（合成フィクスチャ検証済み・製品展開未測定。仕様とゴールデンベクタは [cid-hash.md](cid-hash.md)）。",
    "- 破損の検出（CRC など）は、故意の改変を見つける仕組みではない。", "", "## 出典", "");
  for (const f of formats) {
    const links = [...new Set(features.filter((x) => x.formatId === f.formatId && x.source).map((x) => x.source))];
    out.push(`- ${f.name}: ${links.map((l, i) => `[${i + 1}](${l.startsWith("http") ? l : `../${l}`})`).join(" ")}`);
  }
  return `${out.join("\n")}\n`;
}

const DOC = new URL("../docs/storage-formats.md", import.meta.url);
export const readSource = (): Source => JSON.parse(readFileSync(new URL("./storage-formats.json", import.meta.url), "utf8")) as Source;
export const readDoc = (): string => readFileSync(DOC, "utf8");
if (import.meta.main) writeFileSync(DOC, render(load(readSource())));
