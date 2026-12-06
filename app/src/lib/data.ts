// De onde vêm os exames:
// - em desenvolvimento, o Vite serve a pasta ../data em /data;
// - publicado (Vercel), os arquivos são lidos direto do repositório no GitHub.
// Dá para trocar com a variável de ambiente VITE_DATA_URL.
export const DATA_URL: string =
  import.meta.env.VITE_DATA_URL ??
  (import.meta.env.DEV ? '/data' : 'https://raw.githubusercontent.com/matheuscbrito/trabalho_calculo/main/data')
