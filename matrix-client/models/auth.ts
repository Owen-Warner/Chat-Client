import type { MatrixLoginResponse } from '../types';
import { matrixRequest } from './api';
import { state } from './state';

/**
 * MAPPED: POST /login → POST /_matrix/client/v3/login  (mapping #1)
 */
export async function login(username: string, password: string): Promise<void> {
  const res = await matrixRequest<MatrixLoginResponse>('POST', '/login', {
    type: 'm.login.password',
    identifier: { type: 'm.id.user', user: username },
    password,
  });
  state.accessToken = res.access_token;
  state.currentUserId = res.user_id;
  console.log(`\nLogged in as ${res.user_id}`);
}

/**
 * MAPPED: POST /logout → POST /_matrix/client/v3/logout  (mapping #2)
 */
export async function logout(): Promise<void> {
  await matrixRequest('POST', '/logout', {});
  state.accessToken = null;
  state.currentUserId = null;
  state.activeRoomId = null;
  state.lastEventPerRoom = {};
  console.log('\nLogged out.');
}
