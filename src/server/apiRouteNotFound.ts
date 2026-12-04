import { CodedError } from './codedError.js';

export class ApiRouteNotFoundError extends CodedError<'API_ROUTE_NOT_FOUND'> {
  constructor() {
    super('API_ROUTE_NOT_FOUND', '接口不存在');
  }
}
