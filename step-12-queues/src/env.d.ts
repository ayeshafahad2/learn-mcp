declare namespace Cloudflare {
  interface Env {
    BETTER_AUTH_SECRET: string;
    DATABASE_URL: string;
    ORDER_IMPORT_QUEUE: Queue;
  }
}

interface Env {
  BETTER_AUTH_SECRET: string;
  DATABASE_URL: string;
  ORDER_IMPORT_QUEUE: Queue;
}
