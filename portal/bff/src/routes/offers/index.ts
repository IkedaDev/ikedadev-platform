import { Hono } from 'hono';
import { catalogClient } from '../../clients/catalogClient.js';
import { offersClient } from '../../clients/offersClient.js';
import { telemetryClient } from '../../clients/telemetryClient.js';
import { createOffersCrudRoutes } from './crud.js';
import { createOffersEvaluationRoutes } from './evaluation.js';
import {
  createOfferSchema,
  createOfferWebhookSchema,
  evaluateOffersRequestSchema,
  redeemOffersRequestSchema,
  updateOfferSchema,
  updateOfferWebhookSchema,
  type OffersRoutesDeps,
} from './schemas.js';
import { createOffersWebhooksRoutes } from './webhooks.js';

export {
  createOfferSchema,
  createOfferWebhookSchema,
  evaluateOffersRequestSchema,
  redeemOffersRequestSchema,
  updateOfferSchema,
  updateOfferWebhookSchema,
};
export type { OffersRoutesDeps };

export function createOffersRoutes(
  deps: OffersRoutesDeps = { offersClient, catalogClient, telemetryClient },
): Hono {
  const routes = new Hono();

  // Evaluation & redemption static routes first
  routes.route('/', createOffersEvaluationRoutes(deps));
  // Webhooks MUST be mounted before `crud` so `/webhooks` is never captured by `/:id`
  routes.route('/', createOffersWebhooksRoutes(deps));
  // CRUD & search/active routes
  routes.route('/', createOffersCrudRoutes(deps));

  return routes;
}

export const offersRoutes = createOffersRoutes();
