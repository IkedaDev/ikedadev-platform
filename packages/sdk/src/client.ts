import { HttpClient, type HttpClientConfig } from './http.js';
import { CatalogModule } from './modules/catalog.js';
import { ContentModule } from './modules/content.js';
import { IdentityModule } from './modules/identity.js';

export type IkedaClientConfig = HttpClientConfig;

/**
 * Official IkedaDev Platform SDK client.
 *
 * Modular architecture designed for v0.1 (`content`, `catalog`, `identity`) and
 * zero-breaking-change expansion in v0.2 (`crm`, `events`, `bookings`, `media`, `telemetry`).
 */
export class IkedaClient {
  public readonly http: HttpClient;
  public readonly content: ContentModule;
  public readonly catalog: CatalogModule;
  public readonly identity: IdentityModule;

  constructor(config: IkedaClientConfig) {
    this.http = new HttpClient(config);
    this.content = new ContentModule(this.http);
    this.catalog = new CatalogModule(this.http);
    this.identity = new IdentityModule(this.http);
  }
}

/**
 * Creates a new `IkedaClient` instance with validated routing, security guards, and transport.
 */
export function createIkedaClient(config: IkedaClientConfig): IkedaClient {
  return new IkedaClient(config);
}
