import { ClientSecretCredential } from "@azure/identity";
import { Client } from "@microsoft/microsoft-graph-client";
import { TokenCredentialAuthenticationProvider } from "@microsoft/microsoft-graph-client/authProviders/azureTokenCredentials/index.js";
import { SearchClient, SearchIndexClient, AzureKeyCredential } from "@azure/search-documents";
import { AzureOpenAI } from "openai";
import * as mammoth from "mammoth";
import * as dotenv from "dotenv";
import { createRequire } from "module";
import { CONFIDENTIAL_FILES } from "../config/security.js";
const require = createRequire(import.meta.url);
const pdfParse = require("pdf-parse");

dotenv.config({ path: ".env.local" });

// ─── Configuración ────────────────────────────────────────────────────────────

// 500 palabras por chunk es un balance razonable para documentos legales en español:
// suficiente para capturar una cláusula completa, pero no tanto que el embedding
// diluya la señal semántica con contenido no relacionado.
const CHUNK_SIZE = 500;

// El solapamiento evita que una idea que cruza el límite entre dos chunks
// quede incompleta en ambos. 100 palabras es ~20% del chunk, suficiente
// para mantener coherencia sin duplicar demasiado contenido en el índice.
const CHUNK_OVERLAP = 100;

const BATCH_SIZE = 10;

interface LegalDocument {
  id: string;
  content: string;
  embedding: number[];
  fileName: string;
  fileUrl: string;
  chunkIndex: number;
  securityLevel: "public" | "confidential";
}

// ─── Validación de env vars ───────────────────────────────────────────────────

function getRequiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Variable de entorno requerida no definida: ${name}`);
  return value;
}

function validateEnvVars(): void {
  const required = [
    "AZURE_TENANT_ID",
    "AZURE_CLIENT_ID",
    "AZURE_CLIENT_SECRET",
    "AZURE_OPENAI_ENDPOINT",
    "AZURE_OPENAI_KEY",
    "AZURE_OPENAI_EMBEDDING_DEPLOYMENT",
    "AZURE_SEARCH_ENDPOINT",
    "AZURE_SEARCH_KEY",
    "AZURE_SEARCH_INDEX",
    "SHAREPOINT_SITE_URL",
  ];

  const missing = required.filter((k) => !process.env[k]);
  if (missing.length > 0) {
    throw new Error(`Faltan variables de entorno:\n  ${missing.join("\n  ")}\n\nCopia .env.example a .env.local y completa los valores.`);
  }
}

// ─── Clientes ─────────────────────────────────────────────────────────────────

function buildGraphClient(): Client {
  const credential = new ClientSecretCredential(
    getRequiredEnv("AZURE_TENANT_ID"),
    getRequiredEnv("AZURE_CLIENT_ID"),
    getRequiredEnv("AZURE_CLIENT_SECRET"),
  );

  const authProvider = new TokenCredentialAuthenticationProvider(credential, {
    scopes: ["https://graph.microsoft.com/.default"],
  });

  return Client.initWithMiddleware({ authProvider });
}

function buildOpenAIClient(): AzureOpenAI {
  return new AzureOpenAI({
    endpoint: getRequiredEnv("AZURE_OPENAI_ENDPOINT"),
    apiKey: getRequiredEnv("AZURE_OPENAI_KEY"),
    apiVersion: "2024-02-01",
    deployment: getRequiredEnv("AZURE_OPENAI_EMBEDDING_DEPLOYMENT"),
  });
}

function buildSearchIndexClient(): SearchIndexClient {
  return new SearchIndexClient(
    getRequiredEnv("AZURE_SEARCH_ENDPOINT"),
    new AzureKeyCredential(getRequiredEnv("AZURE_SEARCH_KEY")),
  );
}

function buildSearchClient(): SearchClient<LegalDocument> {
  return new SearchClient<LegalDocument>(
    getRequiredEnv("AZURE_SEARCH_ENDPOINT"),
    getRequiredEnv("AZURE_SEARCH_INDEX"),
    new AzureKeyCredential(getRequiredEnv("AZURE_SEARCH_KEY")),
  );
}

// ─── Crear índice en Azure AI Search ─────────────────────────────────────────

async function ensureIndexExists(indexClient: SearchIndexClient): Promise<void> {
  console.log("Verificando índice en Azure AI Search...");
  const indexName = getRequiredEnv("AZURE_SEARCH_INDEX");

  await indexClient.createOrUpdateIndex({
    name: indexName,
    fields: [
      { name: "id", type: "Edm.String", key: true, filterable: true },
      { name: "content", type: "Edm.String", searchable: true },
      { name: "fileName", type: "Edm.String", filterable: true, searchable: true },
      { name: "fileUrl", type: "Edm.String", hidden: false },
      { name: "chunkIndex", type: "Edm.Int32", filterable: true },
      { name: "securityLevel", type: "Edm.String", filterable: true },
      {
        name: "embedding",
        type: "Collection(Edm.Single)",
        searchable: true,
        vectorSearchDimensions: 3072,
        vectorSearchProfileName: "default-profile",
      },
    ],
    vectorSearch: {
      profiles: [{ name: "default-profile", algorithmConfigurationName: "hnsw-config" }],
      algorithms: [{ name: "hnsw-config", kind: "hnsw" }],
    },
  });

  console.log(`Índice '${indexName}' actualizado.`);
}

// ─── Obtener archivos de SharePoint ──────────────────────────────────────────

async function getSharePointFiles(
  graphClient: Client,
): Promise<{ name: string; url: string; downloadUrl: string }[]> {
  const siteUrl = getRequiredEnv("SHAREPOINT_SITE_URL");

  const url = new URL(siteUrl);
  const siteHost = url.hostname;
  const sitePath = url.pathname.replace(/\/$/, "");

  console.log(`Consultando SharePoint: ${siteHost}${sitePath}`);

  const site = await graphClient.api(`/sites/${siteHost}:${sitePath}`).get();
  const driveItems = await graphClient.api(`/sites/${site.id}/drive/root/children`).get();

  const files: { name: string; url: string; downloadUrl: string }[] = [];

  for (const item of driveItems.value) {
    if (item.file) {
      files.push({
        name: item.name,
        // webUrl es la URL de SharePoint que requiere autenticación para abrirse.
        // Es lo que guardamos en el índice y mostramos al usuario como citation.
        // downloadUrl es una URL pre-autenticada temporal que usamos solo aquí para extraer texto.
        url: item.webUrl,
        downloadUrl: item["@microsoft.graph.downloadUrl"],
      });
    }
  }

  console.log(`Archivos encontrados: ${files.length}`);
  return files;
}

// ─── Extracción de texto ──────────────────────────────────────────────────────

async function extractText(downloadUrl: string, fileName: string): Promise<string> {
  const response = await fetch(downloadUrl);
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} al descargar ${fileName}`);
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  const ext = fileName.split(".").pop()?.toLowerCase();

  if (ext === "docx") {
    const result = await mammoth.extractRawText({ buffer });
    return result.value;
  }

  if (ext === "pdf") {
    const result = await pdfParse(buffer);
    return result.text;
  }

  if (ext === "txt") {
    return buffer.toString("utf-8");
  }

  console.warn(`  Tipo de archivo no soportado: ${fileName}, saltando.`);
  return "";
}

// ─── Chunking con solapamiento ────────────────────────────────────────────────

function chunkText(text: string): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const chunks: string[] = [];
  let start = 0;

  while (start < words.length) {
    const end = Math.min(start + CHUNK_SIZE, words.length);
    chunks.push(words.slice(start, end).join(" "));
    start += CHUNK_SIZE - CHUNK_OVERLAP;
  }

  return chunks;
}

// ─── Embeddings ───────────────────────────────────────────────────────────────

async function generateEmbedding(openAI: AzureOpenAI, text: string): Promise<number[]> {
  const response = await openAI.embeddings.create({
    model: getRequiredEnv("AZURE_OPENAI_EMBEDDING_DEPLOYMENT"),
    input: text,
  });
  return response.data[0].embedding;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log("=== Cipso Legal — Indexer ===\n");

  validateEnvVars();

  const graphClient = buildGraphClient();
  const openAI = buildOpenAIClient();
  const indexClient = buildSearchIndexClient();
  const searchClient = buildSearchClient();

  await ensureIndexExists(indexClient);

  const files = await getSharePointFiles(graphClient);

  const documents: LegalDocument[] = [];
  const failed: string[] = [];

  for (const file of files) {
    console.log(`\nProcesando: ${file.name}`);

    let text: string;
    try {
      text = await extractText(file.downloadUrl, file.name);
    } catch (err) {
      // Un archivo corrupto o inaccesible no debe detener el resto del indexado.
      console.error(`  Error extrayendo texto de ${file.name}:`, err);
      failed.push(file.name);
      continue;
    }

    if (!text.trim()) {
      console.log("  Sin texto extraído, saltando.");
      continue;
    }

    const chunks = chunkText(text);
    console.log(`  Chunks generados: ${chunks.length}`);

    for (let i = 0; i < chunks.length; i++) {
      process.stdout.write(`  Embedding chunk ${i + 1}/${chunks.length}...\r`);

      try {
        const embedding = await generateEmbedding(openAI, chunks[i]);
        documents.push({
          id: `${file.name.replace(/[^a-zA-Z0-9]/g, "_")}_chunk_${i}`,
          content: chunks[i],
          embedding,
          fileName: file.name,
          fileUrl: file.url,
          chunkIndex: i,
          securityLevel: CONFIDENTIAL_FILES.has(file.name) ? "confidential" : "public",
        });
      } catch (err) {
        console.error(`\n  Error generando embedding para ${file.name} chunk ${i}:`, err);
        failed.push(`${file.name} (chunk ${i})`);
      }
    }

    console.log(`\n  ${file.name} indexado.`);
  }

  console.log(`\nSubiendo ${documents.length} chunks a Azure AI Search...`);

  for (let i = 0; i < documents.length; i += BATCH_SIZE) {
    const batch = documents.slice(i, i + BATCH_SIZE);
    await searchClient.uploadDocuments(batch);
    console.log(`  Lote ${Math.floor(i / BATCH_SIZE) + 1}/${Math.ceil(documents.length / BATCH_SIZE)} subido.`);
  }

  console.log("\n=== Indexación completa ===");

  if (failed.length > 0) {
    console.warn(`\n⚠ Archivos con errores (${failed.length}):`);
    failed.forEach((f) => console.warn(`  - ${f}`));
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("Error fatal:", err.message);
  process.exit(1);
});
