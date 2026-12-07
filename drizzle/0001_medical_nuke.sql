ALTER TABLE `photos` ADD `storage_config_id` text REFERENCES storage_configs(id);--> statement-breakpoint
CREATE INDEX `photos_storage_config_idx` ON `photos` (`storage_config_id`);--> statement-breakpoint
CREATE INDEX `photos_storage_path_idx` ON `photos` (`storage_path`);--> statement-breakpoint
CREATE INDEX `photos_thumbnail_path_idx` ON `photos` (`thumbnail_path`);--> statement-breakpoint
CREATE INDEX `photos_video_preview_path_idx` ON `photos` (`video_preview_path`);--> statement-breakpoint
UPDATE `photos` SET `storage_config_id` = (SELECT `id` FROM `storage_configs` WHERE `is_default` = 1 LIMIT 1) WHERE `storage_provider` != 'local' AND `storage_config_id` IS NULL;