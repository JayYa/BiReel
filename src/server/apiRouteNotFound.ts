export class ApiRouteNotFoundError extends Error {
  readonly code = 'API_ROUTE_NOT_FOUND';

  constructor() {
    super('接口不存在');
    this.name = 'ApiRouteNotFoundError';
  }
}
