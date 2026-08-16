#!/usr/bin/env ts-node

import { state } from './models/state';
import { SERVER_URL } from './models/api';
import { login, logout } from './models/auth';
import { anthropic } from './models/summary';
import { ask, header, rl } from './views/console';
import {
  menuListRooms,
  menuViewMessages,
  menuPostMessage,
  menuCreateRoom,
  menuSetPermissions,
  menuSwitchActiveThread,
  menuGetSummary,
  menuJoinRoom,
} from './controllers/menu';

async function mainMenu(): Promise<void> {
  console.log('\nMatrix Chat Client');
  console.log(`Server: ${SERVER_URL}`);
  if (!anthropic) {
    console.log('(Set ANTHROPIC_API_KEY to enable AI summaries)');
  }

  while (true) {
    header('Main Menu');
    console.log(`Server : ${SERVER_URL}`);

    if (state.currentUserId) {
      console.log(`User   : ${state.currentUserId}`);
      console.log(`Active : ${state.activeRoomId ?? '(none)'}`);
      console.log();
      console.log('  1. List threads');
      console.log('  2. View messages in a thread');
      console.log('  3. Post a message');
      console.log('  4. Create a new thread');
      console.log('  5. Set thread permissions');
      console.log('  6. Switch active thread');
      console.log('  7. Get thread summary');
      console.log('  8. Join a room');
      console.log('  9. Logout');
      console.log('  0. Exit');
    } else {
      console.log();
      console.log('  1. Login');
      console.log('  0. Exit');
    }

    const choice = (await ask('\nChoice: ')).trim();

    try {
      if (!state.currentUserId) {
        if (choice === '1') {
          const username = (await ask('Username: ')).trim();
          const password = await ask('Password: ');
          await login(username, password);
        } else if (choice === '0') {
          break;
        } else {
          console.log('Unknown option.');
        }
      } else {
        switch (choice) {
          case '1': await menuListRooms(); break;
          case '2': await menuViewMessages(); break;
          case '3': await menuPostMessage(); break;
          case '4': await menuCreateRoom(); break;
          case '5': await menuSetPermissions(); break;
          case '6': await menuSwitchActiveThread(); break;
          case '7': await menuGetSummary(); break;
          case '8': await menuJoinRoom(); break;
          case '9': await logout(); break;
          case '0': break;
          default: console.log('Unknown option.');
        }
        if (choice === '0') break;
      }
    } catch (e) {
      console.error(`\nError: ${(e as Error).message}`);
    }
  }

  rl.close();
  console.log('\nGoodbye.');
}

mainMenu();
