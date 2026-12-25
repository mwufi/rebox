-- A member's own space has a size limit (CONTRACTS §16), so its size is read before every write to it.
-- These two crm tables had no index that finds all the rows of one space.
create index crm_stage_layer_idx on crm_stage (layer_id);
create index crm_task_layer_idx on crm_task (layer_id);
