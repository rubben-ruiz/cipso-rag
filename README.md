# Cipso — RAG Legal sobre SharePoint

Demo técnica de RAG (Retrieval-Augmented Generation) aplicado al ecosistema Microsoft. El caso de uso es un despacho jurídico que necesita consultar su base documental interna — contratos, políticas, regulaciones — sin salir de su flujo de trabajo.

Lo construí para mostrar cómo se conectan las piezas del stack Azure en un escenario enterprise real: no es un chatbot genérico sino un sistema que responde con referencias exactas a los documentos fuente.

---

## Qué hace

El usuario escribe una consulta en lenguaje natural. El sistema recupera los fragmentos más relevantes de la base documental, los pasa como contexto al modelo, y devuelve una respuesta fundamentada con citas al documento de origen — que el usuario puede abrir directamente desde la interfaz.

```mermaid
flowchart TD
    U([Usuario]) -->|consulta en lenguaje natural| F[Next.js Frontend]
    F -->|POST /api/chat| R[Route Handler]
    R -->|texto de la pregunta| E[Azure OpenAI\ntext-embedding-3-large]
    E -->|vector 3072 dims| S[Azure AI Search\nHNSW]
    S -->|top-4 chunks relevantes| R
    R -->|chunks + historial| G[Azure OpenAI\nGPT-4o · temp 0.1]
    G -->|stream de tokens| F
    F -->|respuesta + citations| U

    SP[SharePoint Online\nMicrosoft Graph API] -->|indexer: docx · pdf · txt| S
```

---

## Stack

| Capa | Tecnología |
|------|-----------|
| Frontend | Next.js 16 (App Router), React 19, TypeScript |
| Modelo de chat | GPT-4o via Azure OpenAI |
| Embeddings | text-embedding-3-large (3072 dimensiones) |
| Búsqueda vectorial | Azure AI Search (HNSW) |
| Documentos | SharePoint Online via Microsoft Graph API |
| Extracción de texto | mammoth (docx), pdf-parse (pdf) |

---

## Cómo funciona el indexador

El script `scripts/indexer.ts` hace el trabajo pesado antes de que el usuario haga su primera consulta:

1. Se autentica en SharePoint con una App Registration de Azure AD (client credentials)
2. Descarga cada archivo de la biblioteca de documentos vía Microsoft Graph
3. Extrae el texto (soporta `.docx`, `.pdf`, `.txt`)
4. Divide el texto en chunks de ~500 palabras con 100 palabras de solapamiento para no perder contexto en los cortes
5. Genera un embedding por chunk y lo indexa en Azure AI Search

```bash
npm run index
```

---

## Antes de empezar

Necesitas crear estos recursos en Azure antes de clonar el repo:

| Recurso | Dónde crearlo | Notas |
|---------|--------------|-------|
| **Azure OpenAI** | [portal.azure.com](https://portal.azure.com) → Azure OpenAI | Crea dos deployments: `gpt-4o` y `text-embedding-3-large` |
| **Azure AI Search** | portal.azure.com → AI Search | Tier **Basic** como mínimo — el tier Free no soporta vectores |
| **App Registration** | portal.azure.com → Azure Active Directory → App registrations | Agrega el permiso de aplicación `Sites.Read.All` en Microsoft Graph, haz clic en **Grant admin consent** y genera un client secret |

---

## Setup local

### 1. Clonar e instalar

```bash
git clone https://github.com/tu-usuario/cipso-rag.git
cd cipso-rag
npm install
```

### 2. Configurar variables de entorno

```bash
cp .env.example .env.local
```

Completa los valores en `.env.local`:

| Variable | Para qué sirve | Cómo obtenerla |
|----------|---------------|----------------|
| `AZURE_OPENAI_ENDPOINT` | URL del recurso Azure OpenAI | portal.azure.com → tu recurso OpenAI → Keys and Endpoint |
| `AZURE_OPENAI_KEY` | API key de Azure OpenAI | Misma sección → Key 1 o Key 2 |
| `AZURE_OPENAI_CHAT_DEPLOYMENT` | Nombre del deployment de GPT-4o | Azure OpenAI Studio → Deployments |
| `AZURE_OPENAI_EMBEDDING_DEPLOYMENT` | Nombre del deployment de embeddings | Azure OpenAI Studio → Deployments |
| `AZURE_SEARCH_ENDPOINT` | URL del recurso Azure AI Search | portal.azure.com → tu recurso AI Search → Overview |
| `AZURE_SEARCH_KEY` | API key de Azure AI Search | tu recurso AI Search → Keys |
| `AZURE_SEARCH_INDEX` | Nombre del índice vectorial | El script lo crea automáticamente; usa `cipso-docs` o el nombre que prefieras |
| `AZURE_TENANT_ID` | ID del tenant de Azure AD | portal.azure.com → Azure Active Directory → Overview |
| `AZURE_CLIENT_ID` | ID de la App Registration | Azure AD → App registrations → tu app → Overview |
| `AZURE_CLIENT_SECRET` | Secret de la App Registration | Azure AD → tu app → Certificates & secrets |
| `SHAREPOINT_SITE_URL` | URL del sitio SharePoint con los documentos | Copia la URL del sitio desde el browser |
| `API_KEY` | Clave para proteger el endpoint `/api/chat` | Genera una con: `openssl rand -base64 32` (o en Node: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`) |
| `NEXT_PUBLIC_API_KEY` | La misma clave, expuesta al browser (solo para entornos de demo/internos) | Debe ser idéntica a `API_KEY` |

### 3. Indexar documentos

Sube tus documentos a la biblioteca raíz del sitio SharePoint configurado, luego ejecuta:

```bash
npm run index
```

El script crea el índice en Azure AI Search si no existe y sube todos los chunks con sus embeddings.

### 4. Correr el frontend

```bash
npm run dev
```

Abre [http://localhost:3100](http://localhost:3100).

---

## Decisiones de diseño que vale la pena mencionar

**Chunk con solapamiento, no chunk limpio**
Los documentos legales tienen cláusulas que se extienden entre párrafos. Sin solapamiento, un corte exacto entre chunks puede partir una idea a la mitad y el modelo no tiene contexto suficiente para responderla bien.

**El modelo no tiene acceso directo a SharePoint**
El modelo solo ve texto plano sin metadatos de SharePoint. Esto es deliberado: separa el plano de recuperación del plano de generación, lo que hace el sistema más predecible y más fácil de auditar.

**Temperature 0.1**
En un caso de uso legal la creatividad del modelo es un problema, no una ventaja. Con temperatura baja el modelo se ciñe al contexto recuperado y es menos propenso a fabricar información.

**Citations renumeradas**
El modelo puede citar internamente [Documento 3] y [Documento 1] saltándose el 2. Antes de devolver la respuesta, el backend renumera las referencias para que el usuario siempre vea [Documento 1], [Documento 2]... en orden y sin huecos.

---

## Estructura del proyecto

```
cipso-rag/
├── app/
│   ├── api/chat/route.ts   # Endpoint RAG: embedding → search → GPT-4o
│   ├── page.tsx            # Chat UI
│   └── layout.tsx
├── scripts/
│   └── indexer.ts          # Indexación de documentos SharePoint
├── .env.example            # Variables requeridas (sin valores)
└── package.json
```

---

## Limitaciones de la demo

Esta demo cubre el flujo central de RAG. Lo que no incluye, y por qué:

| Limitación | Contexto |
|------------|----------|
| **Autenticación de demo** | `x-user-role` es un header que el cliente puede manipular libremente. En producción debe reemplazarse con un claim verificado de Azure AD (token JWT o sesión de servidor). |
| **Solo carpeta raíz de SharePoint** | El indexer lee únicamente `drive/root/children` — no recorre subcarpetas ni múltiples document libraries. Suficiente para una demo; en producción se implementaría recursión o delta sync. |
| **Formatos soportados** | Solo `.docx`, `.pdf` y `.txt`. No incluye Excel, PowerPoint, imágenes con OCR, ni archivos protegidos con contraseña. |
| **Sin reindexación incremental** | `npm run index` sube todos los chunks cada vez. No detecta cambios ni elimina documentos borrados. Para producción se necesitaría un delta basado en `lastModifiedDateTime` de Graph. |

---

Construido sobre Azure OpenAI, Azure AI Search, SharePoint Online y Microsoft Graph.

Web: [rubenruiz.cloud](https://www.rubenruiz.cloud)
Correo: rubben.gruiz@gmail.com
