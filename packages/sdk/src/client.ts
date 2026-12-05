import { HttpClient, type HttpClientConfig } from './http.js';
import { CatalogModule } from './modules/catalog.js';
import { ContentModule } from './modules/content.js';
import { EventsModule } from './modules/events.js';
import { IdentityModule } from './modules/identity.js';

export type IkedaClientConfig = HttpClientConfig;

/**
 * Official IkedaDev Platform SDK client.
 *
 * Modular architecture covering `content`, `catalog`, `identity`, and `events`
 * with zero-breaking-change expansion for remaining services.
 */
export class IkedaClient {
  public readonly http: HttpClient;
  public readonly content: ContentModule;
  public readonly catalog: CatalogModule;
  public readonly identity: IdentityModule;
  public readonly events: EventsModule;

  constructor(config: IkedaClientConfig) {
    this.http = new HttpClient(config);
    this.content = new ContentModule(this.http);
    this.catalog = new CatalogModule(this.http);
    this.identity = new IdentityModule(this.http);
    this.events = new EventsModule(this.http);
  }
}

/**
 * Creates a new `IkedaClient` instance with validated routing, security guards, and transport.
 */
export function createIkedaClient(config: IkedaClientConfig): IkedaClient {
  return new IkedaClient(config);
}
