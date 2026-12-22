CREATE TABLE "user_preferences" (
	"user_id" text PRIMARY KEY NOT NULL,
	"inference_enabled" boolean DEFAULT true NOT NULL,
	"favorite_cuisines" text[] DEFAULT '{}' NOT NULL,
	"avoid_cuisines" text[] DEFAULT '{}' NOT NULL,
	"spice_preference" integer,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "user_preferences" ADD CONSTRAINT "user_preferences_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;