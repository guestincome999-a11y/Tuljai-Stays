import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { fileURLToPath, URL } from 'node:url';

const require = createRequire(import.meta.url);
require('ts-node').register({
  project: fileURLToPath(new URL('../tsconfig.json', import.meta.url)),
  transpileOnly: true,
});
require('reflect-metadata');
const { plainToInstance } = require('class-transformer');
const { validate } = require('class-validator');

const { ROLES_KEY } = require('../src/modules/auth/decorators/roles.decorator.ts');
const { RolesGuard } = require('../src/modules/auth/guards/roles.guard.ts');
const { ParkingLocationDto } = require('../src/modules/operations/dto/parking-location.dto.ts');
const {
  AdminParkingLocationsController,
} = require('../src/modules/operations/parking-locations.controller.ts');
const {
  ParkingLocationsService,
} = require('../src/modules/operations/parking-locations.service.ts');

test('parking mutation routes require admin authorization', async () => {
  assert.deepEqual(Reflect.getMetadata(ROLES_KEY, AdminParkingLocationsController), ['ADMIN']);
  const guard = new RolesGuard({ getAllAndOverride: () => ['ADMIN'] }, {});
  for (const role of ['PILGRIM', 'OWNER', 'STAFF']) {
    assert.equal(
      await guard.canActivate({
        getHandler: () => {},
        getClass: () => {},
        switchToHttp: () => ({ getRequest: () => ({ user: { roles: [role] } }) }),
      }),
      false,
    );
  }
  assert.equal(
    await guard.canActivate({
      getHandler: () => {},
      getClass: () => {},
      switchToHttp: () => ({ getRequest: () => ({ user: { roles: ['ADMIN'] } }) }),
    }),
    true,
  );
});

test('parking input accepts HTTPS Google Maps links and rejects other hosts and coordinates', async () => {
  const valid = plainToInstance(ParkingLocationDto, {
    name: 'Temple Parking',
    googleMapsLink: 'https://maps.app.goo.gl/Z6RrV8voHdySbCBr7',
    status: 'AVAILABLE',
    isActive: true,
    isFestivalSpecific: false,
    displayOrder: 0,
  });
  assert.deepEqual(await validate(valid), []);
  const invalid = plainToInstance(ParkingLocationDto, {
    ...valid,
    googleMapsLink: 'https://example.com/parking',
    latitude: 130,
  });
  assert.ok((await validate(invalid)).length > 0);
});

test('public parking results query only active records and use display order', async () => {
  let query;
  const rows = [{ id: 'active', isActive: true }];
  const service = new ParkingLocationsService(
    {
      parkingLocation: {
        findMany: async (input) => {
          query = input;
          return rows;
        },
      },
    },
    { publishToRole() {} },
  );
  assert.deepEqual(await service.listActive(), rows);
  assert.deepEqual(query, {
    where: { isActive: true },
    orderBy: [{ displayOrder: 'asc' }, { name: 'asc' }],
  });
});

test('deactivation writes inactive state and synchronizes pilgrims', async () => {
  const updates = [];
  const events = [];
  const prisma = {
    parkingLocation: {
      findUnique: async () => ({ id: 'parking-id' }),
      update: async (input) => {
        updates.push(input);
        return { id: 'parking-id', isActive: false };
      },
    },
  };
  const service = new ParkingLocationsService(prisma, {
    publishToRole: (...args) => events.push(args),
  });
  await service.deactivate('parking-id');
  assert.deepEqual(updates[0], { where: { id: 'parking-id' }, data: { isActive: false } });
  assert.deepEqual(events[0], ['PILGRIM', 'festival:updated', { parkingLocations: true }]);
});
