export const CONFIDENTIAL_FILES = new Set<string>([
  // Agrega aquí los nombres de archivo exactos (case-sensitive) que son confidenciales.
  // Deben coincidir con el campo `name` que devuelve SharePoint Graph API.
  // Ejemplo: "estrategia_litigio_abc.pdf"
  "05_acuerdo_confidencialidad_nda.docx",
]);

export const PRIVILEGED_ROLES = new Set<string>(["socio"]);
