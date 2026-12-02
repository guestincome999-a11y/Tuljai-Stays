CREATE TYPE "ParkingStatus" AS ENUM ('AVAILABLE', 'SLIGHTLY_BUSY', 'BUSY', 'FULL');

CREATE TABLE "parking_locations" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "name" TEXT NOT NULL,
  "description" TEXT,
  "address" TEXT,
  "google_maps_link" TEXT NOT NULL,
  "latitude" DOUBLE PRECISION,
  "longitude" DOUBLE PRECISION,
  "type" TEXT NOT NULL DEFAULT 'PUBLIC',
  "status" "ParkingStatus" NOT NULL DEFAULT 'AVAILABLE',
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "is_festival_specific" BOOLEAN NOT NULL DEFAULT false,
  "display_order" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "parking_locations_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "parking_locations_google_maps_link_key" ON "parking_locations"("google_maps_link");
CREATE INDEX "parking_locations_is_active_display_order_idx" ON "parking_locations"("is_active", "display_order");
CREATE INDEX "parking_locations_is_festival_specific_status_idx" ON "parking_locations"("is_festival_specific", "status");

INSERT INTO "parking_locations" (
  "id", "name", "description", "address", "google_maps_link", "type", "status", "is_active", "is_festival_specific", "display_order", "updated_at"
) VALUES (
  gen_random_uuid(), 'Temple Parking', 'Official parking location near Shri Tulja Bhavani Temple.', 'Tuljapur, Maharashtra', 'https://maps.app.goo.gl/Z6RrV8voHdySbCBr7', 'TEMPLE', 'AVAILABLE', true, false, 0, CURRENT_TIMESTAMP
) ON CONFLICT ("google_maps_link") DO NOTHING;
