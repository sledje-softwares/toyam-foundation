
export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]

export type Database = {
  
  "graphql_public": {
          Tables: {
            [_ in never]: never
          }
          Views: {
            [_ in never]: never
          }
          Functions: {
            "graphql":
{ Args: { "extensions"?: Json,"operationName"?: string,"query"?: string,"variables"?: Json }; Returns: Json
                           }
          }
          Enums: {
            [_ in never]: never
          }
          CompositeTypes: {
            [_ in never]: never
          }
        },"public": {
          Tables: {
            "alert_devices": {
                  Row: {
                    "app_version": string | null,"fcm_token": string,"finish_reason": string | null,"finished_at": string | null,"id": string,"last_seen_at": string | null,"profile_id": string,"registered_at": string,"secret_sha256": string
                  }
                  ComputedFields: never
                  Insert: {
                    "app_version"?: string | null,"fcm_token": string,"finish_reason"?: string | null,"finished_at"?: string | null,"id"?: string,"last_seen_at"?: string | null,"profile_id": string,"registered_at"?: string,"secret_sha256": string
                  }
                  Update: {
                    "app_version"?: string | null,"fcm_token"?: string,"finish_reason"?: string | null,"finished_at"?: string | null,"id"?: string,"last_seen_at"?: string | null,"profile_id"?: string,"registered_at"?: string,"secret_sha256"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "alert_devices_profile_id_fkey"
      columns: ["profile_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "alert_devices_profile_id_fkey"
      columns: ["profile_id"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    }
                  ]
                },"app_settings": {
                  Row: {
                    "description": string | null,"key": string,"updated_at": string,"value": NonNullable<Json>
                  }
                  ComputedFields: never
                  Insert: {
                    "description"?: string | null,"key": string,"updated_at"?: string,"value": NonNullable<Json>
                  }
                  Update: {
                    "description"?: string | null,"key"?: string,"updated_at"?: string,"value"?: NonNullable<Json>
                  }
                  Relationships: [
                    
                  ]
                },"assignment_rule_members": {
                  Row: {
                    "profile_id": string,"rule_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "profile_id": string,"rule_id": string
                  }
                  Update: {
                    "profile_id"?: string,"rule_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "assignment_rule_members_profile_id_fkey"
      columns: ["profile_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "assignment_rule_members_profile_id_fkey"
      columns: ["profile_id"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "assignment_rule_members_rule_id_fkey"
      columns: ["rule_id"]
isOneToOne: false
      referencedRelation: "assignment_rules"
      referencedColumns: ["id"]
    }
                  ]
                },"assignment_rules": {
                  Row: {
                    "claim_type": Database["public"]['Enums']["claim_type"] | null,"created_at": string,"id": string,"insurer_id": string | null,"is_active": boolean,"name": string,"priority": number,"strategy": Database["public"]['Enums']["assignment_strategy"],"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "claim_type"?: Database["public"]['Enums']["claim_type"] | null,"created_at"?: string,"id"?: string,"insurer_id"?: string | null,"is_active"?: boolean,"name": string,"priority"?: number,"strategy"?: Database["public"]['Enums']["assignment_strategy"],"updated_at"?: string
                  }
                  Update: {
                    "claim_type"?: Database["public"]['Enums']["claim_type"] | null,"created_at"?: string,"id"?: string,"insurer_id"?: string | null,"is_active"?: boolean,"name"?: string,"priority"?: number,"strategy"?: Database["public"]['Enums']["assignment_strategy"],"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "assignment_rules_insurer_id_fkey"
      columns: ["insurer_id"]
isOneToOne: false
      referencedRelation: "insurers"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "assignment_rules_insurer_id_fkey"
      columns: ["insurer_id"]
isOneToOne: false
      referencedRelation: "v_insurer_money"
      referencedColumns: ["insurer_id"]
    }
                  ]
                },"assist_limit_config": {
                  Row: {
                    "alert_at_percent": number,"config_sha256": string,"hard_stop": boolean,"id": boolean,"loaded_at": string,"loaded_by": string | null,"monthly_budget_usd": number,"version": number
                  }
                  ComputedFields: never
                  Insert: {
                    "alert_at_percent": number,"config_sha256": string,"hard_stop"?: boolean,"id"?: boolean,"loaded_at"?: string,"loaded_by"?: string | null,"monthly_budget_usd": number,"version": number
                  }
                  Update: {
                    "alert_at_percent"?: number,"config_sha256"?: string,"hard_stop"?: boolean,"id"?: boolean,"loaded_at"?: string,"loaded_by"?: string | null,"monthly_budget_usd"?: number,"version"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "assist_limit_config_loaded_by_fkey"
      columns: ["loaded_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "assist_limit_config_loaded_by_fkey"
      columns: ["loaded_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    }
                  ]
                },"assist_limits": {
                  Row: {
                    "action": string,"max_input_chars": number | null,"per_case_per_day": number | null,"per_user_per_day": number,"per_user_per_minute": number | null,"role": Database["public"]['Enums']["user_role"] | null,"updated_at": string,"updated_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "action": string,"max_input_chars"?: number | null,"per_case_per_day"?: number | null,"per_user_per_day": number,"per_user_per_minute"?: number | null,"role"?: Database["public"]['Enums']["user_role"] | null,"updated_at"?: string,"updated_by"?: string | null
                  }
                  Update: {
                    "action"?: string,"max_input_chars"?: number | null,"per_case_per_day"?: number | null,"per_user_per_day"?: number,"per_user_per_minute"?: number | null,"role"?: Database["public"]['Enums']["user_role"] | null,"updated_at"?: string,"updated_by"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "assist_limits_updated_by_fkey"
      columns: ["updated_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "assist_limits_updated_by_fkey"
      columns: ["updated_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    }
                  ]
                },"audit_log": {
                  Row: {
                    "action": string,"actor_id": string | null,"at": string,"id": number,"new_data": Json | null,"old_data": Json | null,"record_id": string | null,"table_name": string
                  }
                  ComputedFields: never
                  Insert: {
                    "action": string,"actor_id"?: string | null,"at"?: string,"id"?: never,"new_data"?: Json | null,"old_data"?: Json | null,"record_id"?: string | null,"table_name": string
                  }
                  Update: {
                    "action"?: string,"actor_id"?: string | null,"at"?: string,"id"?: never,"new_data"?: Json | null,"old_data"?: Json | null,"record_id"?: string | null,"table_name"?: string
                  }
                  Relationships: [
                    
                  ]
                },"case_assignments": {
                  Row: {
                    "assigned_at": string,"assigned_by": string | null,"assignee_id": string,"case_id": string,"id": number,"method": string,"reason": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "assigned_at"?: string,"assigned_by"?: string | null,"assignee_id": string,"case_id": string,"id"?: never,"method": string,"reason"?: string | null
                  }
                  Update: {
                    "assigned_at"?: string,"assigned_by"?: string | null,"assignee_id"?: string,"case_id"?: string,"id"?: never,"method"?: string,"reason"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "case_assignments_assigned_by_fkey"
      columns: ["assigned_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "case_assignments_assigned_by_fkey"
      columns: ["assigned_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "case_assignments_assignee_id_fkey"
      columns: ["assignee_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "case_assignments_assignee_id_fkey"
      columns: ["assignee_id"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "case_assignments_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "cases"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "case_assignments_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_dashboard"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "case_assignments_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_money"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "case_assignments_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_report_progress"
      referencedColumns: ["case_id"]
    }
                  ]
                },"case_bills": {
                  Row: {
                    "amount_paise": number,"case_id": string,"created_at": string,"created_by": string,"id": string,"invoice_date": string | null,"invoice_no": string | null,"note": string | null,"updated_at": string,"updated_by": string
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_paise": number,"case_id": string,"created_at"?: string,"created_by": string,"id"?: string,"invoice_date"?: string | null,"invoice_no"?: string | null,"note"?: string | null,"updated_at"?: string,"updated_by": string
                  }
                  Update: {
                    "amount_paise"?: number,"case_id"?: string,"created_at"?: string,"created_by"?: string,"id"?: string,"invoice_date"?: string | null,"invoice_no"?: string | null,"note"?: string | null,"updated_at"?: string,"updated_by"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "case_bills_case_id_fkey"
      columns: ["case_id"]
isOneToOne: true
      referencedRelation: "cases"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "case_bills_case_id_fkey"
      columns: ["case_id"]
isOneToOne: true
      referencedRelation: "v_case_dashboard"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "case_bills_case_id_fkey"
      columns: ["case_id"]
isOneToOne: true
      referencedRelation: "v_case_money"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "case_bills_case_id_fkey"
      columns: ["case_id"]
isOneToOne: true
      referencedRelation: "v_report_progress"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "case_bills_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "case_bills_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "case_bills_updated_by_fkey"
      columns: ["updated_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "case_bills_updated_by_fkey"
      columns: ["updated_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    }
                  ]
                },"case_entities": {
                  Row: {
                    "case_id": string,"entity_id": string,"relation": string
                  }
                  ComputedFields: never
                  Insert: {
                    "case_id": string,"entity_id": string,"relation"?: string
                  }
                  Update: {
                    "case_id"?: string,"entity_id"?: string,"relation"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "case_entities_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "cases"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "case_entities_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_dashboard"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "case_entities_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_money"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "case_entities_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_report_progress"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "case_entities_entity_id_fkey"
      columns: ["entity_id"]
isOneToOne: false
      referencedRelation: "entities"
      referencedColumns: ["id"]
    }
                  ]
                },"case_field_values": {
                  Row: {
                    "case_id": string,"confidence": number | null,"field_id": string,"id": string,"source": Database["public"]['Enums']["field_value_source"],"source_evidence_id": string | null,"source_ref": Json | null,"updated_at": string,"updated_by": string | null,"value": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "case_id": string,"confidence"?: number | null,"field_id": string,"id"?: string,"source"?: Database["public"]['Enums']["field_value_source"],"source_evidence_id"?: string | null,"source_ref"?: Json | null,"updated_at"?: string,"updated_by"?: string | null,"value"?: string | null
                  }
                  Update: {
                    "case_id"?: string,"confidence"?: number | null,"field_id"?: string,"id"?: string,"source"?: Database["public"]['Enums']["field_value_source"],"source_evidence_id"?: string | null,"source_ref"?: Json | null,"updated_at"?: string,"updated_by"?: string | null,"value"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "case_field_values_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "cases"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "case_field_values_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_dashboard"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "case_field_values_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_money"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "case_field_values_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_report_progress"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "case_field_values_field_id_fkey"
      columns: ["field_id"]
isOneToOne: false
      referencedRelation: "case_template_fields"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "case_field_values_source_evidence_id_fkey"
      columns: ["source_evidence_id"]
isOneToOne: false
      referencedRelation: "evidence"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "case_field_values_source_evidence_id_fkey"
      columns: ["source_evidence_id"]
isOneToOne: false
      referencedRelation: "v_evidence_processing"
      referencedColumns: ["evidence_id"]
    },{
      foreignKeyName: "case_field_values_source_evidence_id_fkey"
      columns: ["source_evidence_id"]
isOneToOne: false
      referencedRelation: "v_field_evidence_labels"
      referencedColumns: ["evidence_id"]
    },{
      foreignKeyName: "case_field_values_updated_by_fkey"
      columns: ["updated_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "case_field_values_updated_by_fkey"
      columns: ["updated_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    }
                  ]
                },"case_judgements": {
                  Row: {
                    "case_id": string,"created_at": string,"created_by": string,"id": string,"notes": string,"outcome_key": string,"template_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "case_id": string,"created_at"?: string,"created_by": string,"id"?: string,"notes": string,"outcome_key": string,"template_id": string
                  }
                  Update: {
                    "case_id"?: string,"created_at"?: string,"created_by"?: string,"id"?: string,"notes"?: string,"outcome_key"?: string,"template_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "case_judgements_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "cases"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "case_judgements_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_dashboard"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "case_judgements_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_money"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "case_judgements_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_report_progress"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "case_judgements_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "case_judgements_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "case_judgements_template_id_fkey"
      columns: ["template_id"]
isOneToOne: false
      referencedRelation: "case_templates"
      referencedColumns: ["id"]
    }
                  ]
                },"case_messages": {
                  Row: {
                    "body": string | null,"case_id": string,"client_message_id": string | null,"created_at": string,"id": string,"kind": Database["public"]['Enums']["message_kind"],"reply_to_id": string | null,"sender_id": string | null,"task_id": string | null,"visibility": string,"withdrawn_at": string | null,"withdrawn_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "body"?: string | null,"case_id": string,"client_message_id"?: string | null,"created_at"?: string,"id"?: string,"kind": Database["public"]['Enums']["message_kind"],"reply_to_id"?: string | null,"sender_id"?: string | null,"task_id"?: string | null,"visibility"?: string,"withdrawn_at"?: string | null,"withdrawn_by"?: string | null
                  }
                  Update: {
                    "body"?: string | null,"case_id"?: string,"client_message_id"?: string | null,"created_at"?: string,"id"?: string,"kind"?: Database["public"]['Enums']["message_kind"],"reply_to_id"?: string | null,"sender_id"?: string | null,"task_id"?: string | null,"visibility"?: string,"withdrawn_at"?: string | null,"withdrawn_by"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "case_messages_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "cases"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "case_messages_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_dashboard"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "case_messages_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_money"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "case_messages_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_report_progress"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "case_messages_reply_to_id_fkey"
      columns: ["reply_to_id"]
isOneToOne: false
      referencedRelation: "case_messages"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "case_messages_sender_id_fkey"
      columns: ["sender_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "case_messages_sender_id_fkey"
      columns: ["sender_id"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "case_messages_task_id_fkey"
      columns: ["task_id"]
isOneToOne: false
      referencedRelation: "tasks"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "case_messages_withdrawn_by_fkey"
      columns: ["withdrawn_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "case_messages_withdrawn_by_fkey"
      columns: ["withdrawn_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    }
                  ]
                },"case_status_history": {
                  Row: {
                    "case_id": string,"changed_at": string,"changed_by": string | null,"from_status": Database["public"]['Enums']["case_status"] | null,"id": number,"note": string | null,"to_status": Database["public"]['Enums']["case_status"]
                  }
                  ComputedFields: never
                  Insert: {
                    "case_id": string,"changed_at"?: string,"changed_by"?: string | null,"from_status"?: Database["public"]['Enums']["case_status"] | null,"id"?: never,"note"?: string | null,"to_status": Database["public"]['Enums']["case_status"]
                  }
                  Update: {
                    "case_id"?: string,"changed_at"?: string,"changed_by"?: string | null,"from_status"?: Database["public"]['Enums']["case_status"] | null,"id"?: never,"note"?: string | null,"to_status"?: Database["public"]['Enums']["case_status"]
                  }
                  Relationships: [
                    {
      foreignKeyName: "case_status_history_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "cases"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "case_status_history_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_dashboard"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "case_status_history_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_money"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "case_status_history_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_report_progress"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "case_status_history_changed_by_fkey"
      columns: ["changed_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "case_status_history_changed_by_fkey"
      columns: ["changed_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    }
                  ]
                },"case_template_category_fields": {
                  Row: {
                    "category_id": string,"field_id": string,"score": number,"template_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "category_id": string,"field_id": string,"score": number,"template_id": string
                  }
                  Update: {
                    "category_id"?: string,"field_id"?: string,"score"?: number,"template_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "case_template_category_fields_category_id_fkey"
      columns: ["category_id"]
isOneToOne: false
      referencedRelation: "evidence_categories"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "case_template_category_fields_field_id_template_id_fkey"
      columns: ["field_id","template_id"]
isOneToOne: false
      referencedRelation: "case_template_fields"
      referencedColumns: ["id","template_id"]
    },{
      foreignKeyName: "case_template_category_fields_template_id_fkey"
      columns: ["template_id"]
isOneToOne: false
      referencedRelation: "case_templates"
      referencedColumns: ["id"]
    }
                  ]
                },"case_template_checklists": {
                  Row: {
                    "checklist_template_id": string,"is_default": boolean,"template_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "checklist_template_id": string,"is_default"?: boolean,"template_id": string
                  }
                  Update: {
                    "checklist_template_id"?: string,"is_default"?: boolean,"template_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "case_template_checklists_checklist_template_id_fkey"
      columns: ["checklist_template_id"]
isOneToOne: false
      referencedRelation: "checklist_templates"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "case_template_checklists_template_id_fkey"
      columns: ["template_id"]
isOneToOne: false
      referencedRelation: "case_templates"
      referencedColumns: ["id"]
    }
                  ]
                },"case_template_fields": {
                  Row: {
                    "assist_mode": string,"check_group": string | null,"check_kind": string | null,"draft_enabled": boolean,"extract": NonNullable<Json>,"field_type": Database["public"]['Enums']["template_field_type"],"help_text": string | null,"id": string,"is_required": boolean,"key": string,"label": string,"options": NonNullable<Json>,"position": number,"section_id": string,"source": Database["public"]['Enums']["template_field_source"],"template_id": string,"text_markup": boolean,"text_shape": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "assist_mode"?: string,"check_group"?: string | null,"check_kind"?: string | null,"draft_enabled"?: boolean,"extract"?: NonNullable<Json>,"field_type"?: Database["public"]['Enums']["template_field_type"],"help_text"?: string | null,"id"?: string,"is_required"?: boolean,"key": string,"label": string,"options"?: NonNullable<Json>,"position": number,"section_id": string,"source"?: Database["public"]['Enums']["template_field_source"],"template_id": string,"text_markup"?: boolean,"text_shape"?: string | null
                  }
                  Update: {
                    "assist_mode"?: string,"check_group"?: string | null,"check_kind"?: string | null,"draft_enabled"?: boolean,"extract"?: NonNullable<Json>,"field_type"?: Database["public"]['Enums']["template_field_type"],"help_text"?: string | null,"id"?: string,"is_required"?: boolean,"key"?: string,"label"?: string,"options"?: NonNullable<Json>,"position"?: number,"section_id"?: string,"source"?: Database["public"]['Enums']["template_field_source"],"template_id"?: string,"text_markup"?: boolean,"text_shape"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "case_template_fields_section_id_template_id_fkey"
      columns: ["section_id","template_id"]
isOneToOne: false
      referencedRelation: "case_template_sections"
      referencedColumns: ["id","template_id"]
    }
                  ]
                },"case_template_section_categories": {
                  Row: {
                    "category_id": string,"position": number,"section_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "category_id": string,"position"?: number,"section_id": string
                  }
                  Update: {
                    "category_id"?: string,"position"?: number,"section_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "case_template_section_categories_category_id_fkey"
      columns: ["category_id"]
isOneToOne: false
      referencedRelation: "evidence_categories"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "case_template_section_categories_section_id_fkey"
      columns: ["section_id"]
isOneToOne: false
      referencedRelation: "case_template_sections"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "case_template_section_categories_section_id_fkey"
      columns: ["section_id"]
isOneToOne: false
      referencedRelation: "v_report_progress"
      referencedColumns: ["section_id"]
    }
                  ]
                },"case_template_sections": {
                  Row: {
                    "guidance": string | null,"id": string,"key": string,"position": number,"template_id": string,"title": string
                  }
                  ComputedFields: never
                  Insert: {
                    "guidance"?: string | null,"id"?: string,"key": string,"position": number,"template_id": string,"title": string
                  }
                  Update: {
                    "guidance"?: string | null,"id"?: string,"key"?: string,"position"?: number,"template_id"?: string,"title"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "case_template_sections_template_id_fkey"
      columns: ["template_id"]
isOneToOne: false
      referencedRelation: "case_templates"
      referencedColumns: ["id"]
    }
                  ]
                },"case_templates": {
                  Row: {
                    "claim_type": Database["public"]['Enums']["claim_type"],"config_sha256": string | null,"created_at": string,"created_by": string | null,"default_output_format": string,"docx_template_path": string | null,"draft_prompt": string | null,"id": string,"insurer_id": string,"intake_rules": NonNullable<Json>,"is_active": boolean,"judgement": Json | null,"name": string,"output_formats": (string)[],"report_email": NonNullable<Json>,"report_layout": Json | null,"requires_approval": boolean,"source_file": string | null,"updated_at": string,"variant": string,"version": number
                  }
                  ComputedFields: never
                  Insert: {
                    "claim_type": Database["public"]['Enums']["claim_type"],"config_sha256"?: string | null,"created_at"?: string,"created_by"?: string | null,"default_output_format"?: string,"docx_template_path"?: string | null,"draft_prompt"?: string | null,"id"?: string,"insurer_id": string,"intake_rules"?: NonNullable<Json>,"is_active"?: boolean,"judgement"?: Json | null,"name": string,"output_formats"?: (string)[],"report_email"?: NonNullable<Json>,"report_layout"?: Json | null,"requires_approval"?: boolean,"source_file"?: string | null,"updated_at"?: string,"variant"?: string,"version"?: number
                  }
                  Update: {
                    "claim_type"?: Database["public"]['Enums']["claim_type"],"config_sha256"?: string | null,"created_at"?: string,"created_by"?: string | null,"default_output_format"?: string,"docx_template_path"?: string | null,"draft_prompt"?: string | null,"id"?: string,"insurer_id"?: string,"intake_rules"?: NonNullable<Json>,"is_active"?: boolean,"judgement"?: Json | null,"name"?: string,"output_formats"?: (string)[],"report_email"?: NonNullable<Json>,"report_layout"?: Json | null,"requires_approval"?: boolean,"source_file"?: string | null,"updated_at"?: string,"variant"?: string,"version"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "case_templates_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "case_templates_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "case_templates_insurer_id_fkey"
      columns: ["insurer_id"]
isOneToOne: false
      referencedRelation: "insurers"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "case_templates_insurer_id_fkey"
      columns: ["insurer_id"]
isOneToOne: false
      referencedRelation: "v_insurer_money"
      referencedColumns: ["insurer_id"]
    }
                  ]
                },"case_thread_reads": {
                  Row: {
                    "case_id": string,"last_read_at": string,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "case_id": string,"last_read_at"?: string,"user_id": string
                  }
                  Update: {
                    "case_id"?: string,"last_read_at"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "case_thread_reads_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "cases"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "case_thread_reads_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_dashboard"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "case_thread_reads_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_money"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "case_thread_reads_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_report_progress"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "case_thread_reads_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "case_thread_reads_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    }
                  ]
                },"cases": {
                  Row: {
                    "assignment_method": string | null,"case_ref": string,"claim_amount": number | null,"claim_type": Database["public"]['Enums']["claim_type"],"closed_at": string | null,"created_at": string,"created_by": string | null,"due_at": string | null,"id": string,"incident_date": string | null,"insurer_claim_no": string,"insurer_id": string,"office_assigned_at": string | null,"office_owner_id": string | null,"orchestrator_id": string | null,"policy_no": string | null,"received_at": string,"status": Database["public"]['Enums']["case_status"],"suspicion_summary": string | null,"template_id": string | null,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "assignment_method"?: string | null,"case_ref": string,"claim_amount"?: number | null,"claim_type": Database["public"]['Enums']["claim_type"],"closed_at"?: string | null,"created_at"?: string,"created_by"?: string | null,"due_at"?: string | null,"id"?: string,"incident_date"?: string | null,"insurer_claim_no": string,"insurer_id": string,"office_assigned_at"?: string | null,"office_owner_id"?: string | null,"orchestrator_id"?: string | null,"policy_no"?: string | null,"received_at"?: string,"status"?: Database["public"]['Enums']["case_status"],"suspicion_summary"?: string | null,"template_id"?: string | null,"updated_at"?: string
                  }
                  Update: {
                    "assignment_method"?: string | null,"case_ref"?: string,"claim_amount"?: number | null,"claim_type"?: Database["public"]['Enums']["claim_type"],"closed_at"?: string | null,"created_at"?: string,"created_by"?: string | null,"due_at"?: string | null,"id"?: string,"incident_date"?: string | null,"insurer_claim_no"?: string,"insurer_id"?: string,"office_assigned_at"?: string | null,"office_owner_id"?: string | null,"orchestrator_id"?: string | null,"policy_no"?: string | null,"received_at"?: string,"status"?: Database["public"]['Enums']["case_status"],"suspicion_summary"?: string | null,"template_id"?: string | null,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "cases_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "cases_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "cases_insurer_id_fkey"
      columns: ["insurer_id"]
isOneToOne: false
      referencedRelation: "insurers"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "cases_insurer_id_fkey"
      columns: ["insurer_id"]
isOneToOne: false
      referencedRelation: "v_insurer_money"
      referencedColumns: ["insurer_id"]
    },{
      foreignKeyName: "cases_office_owner_id_fkey"
      columns: ["office_owner_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "cases_office_owner_id_fkey"
      columns: ["office_owner_id"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "cases_orchestrator_id_fkey"
      columns: ["orchestrator_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "cases_orchestrator_id_fkey"
      columns: ["orchestrator_id"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "cases_template_id_fkey"
      columns: ["template_id"]
isOneToOne: false
      referencedRelation: "case_templates"
      referencedColumns: ["id"]
    }
                  ]
                },"checklist_template_items": {
                  Row: {
                    "camera_only": boolean,"category_id": string | null,"description": string,"id": string,"is_extra": boolean,"is_mandatory": boolean,"position": number,"required_evidence_type": Database["public"]['Enums']["evidence_type"],"template_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "camera_only"?: boolean,"category_id"?: string | null,"description": string,"id"?: string,"is_extra"?: boolean,"is_mandatory"?: boolean,"position": number,"required_evidence_type"?: Database["public"]['Enums']["evidence_type"],"template_id": string
                  }
                  Update: {
                    "camera_only"?: boolean,"category_id"?: string | null,"description"?: string,"id"?: string,"is_extra"?: boolean,"is_mandatory"?: boolean,"position"?: number,"required_evidence_type"?: Database["public"]['Enums']["evidence_type"],"template_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "checklist_template_items_category_id_fkey"
      columns: ["category_id"]
isOneToOne: false
      referencedRelation: "evidence_categories"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "checklist_template_items_template_id_fkey"
      columns: ["template_id"]
isOneToOne: false
      referencedRelation: "checklist_templates"
      referencedColumns: ["id"]
    }
                  ]
                },"checklist_templates": {
                  Row: {
                    "claim_type": Database["public"]['Enums']["claim_type"],"created_at": string,"default_intention": string | null,"id": string,"insurer_id": string | null,"is_active": boolean,"name": string,"updated_at": string,"version": number
                  }
                  ComputedFields: never
                  Insert: {
                    "claim_type": Database["public"]['Enums']["claim_type"],"created_at"?: string,"default_intention"?: string | null,"id"?: string,"insurer_id"?: string | null,"is_active"?: boolean,"name": string,"updated_at"?: string,"version"?: number
                  }
                  Update: {
                    "claim_type"?: Database["public"]['Enums']["claim_type"],"created_at"?: string,"default_intention"?: string | null,"id"?: string,"insurer_id"?: string | null,"is_active"?: boolean,"name"?: string,"updated_at"?: string,"version"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "checklist_templates_insurer_id_fkey"
      columns: ["insurer_id"]
isOneToOne: false
      referencedRelation: "insurers"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "checklist_templates_insurer_id_fkey"
      columns: ["insurer_id"]
isOneToOne: false
      referencedRelation: "v_insurer_money"
      referencedColumns: ["insurer_id"]
    }
                  ]
                },"compiled_pdf_jobs": {
                  Row: {
                    "attempts": number,"case_id": string,"checklist_item_id": string | null,"client_request_id": string,"created_at": string,"evidence_id": string | null,"finished_at": string | null,"id": string,"last_error": string | null,"locked_at": string | null,"locked_by": string | null,"max_attempts": number,"message_id": string | null,"page_count": number | null,"requested_by": string,"run_after": string,"skipped": NonNullable<Json>,"source_ids": (string)[],"started_at": string | null,"status": Database["public"]['Enums']["job_status"],"task_id": string,"title": string
                  }
                  ComputedFields: never
                  Insert: {
                    "attempts"?: number,"case_id": string,"checklist_item_id"?: string | null,"client_request_id": string,"created_at"?: string,"evidence_id"?: string | null,"finished_at"?: string | null,"id"?: string,"last_error"?: string | null,"locked_at"?: string | null,"locked_by"?: string | null,"max_attempts"?: number,"message_id"?: string | null,"page_count"?: number | null,"requested_by": string,"run_after"?: string,"skipped"?: NonNullable<Json>,"source_ids": (string)[],"started_at"?: string | null,"status"?: Database["public"]['Enums']["job_status"],"task_id": string,"title": string
                  }
                  Update: {
                    "attempts"?: number,"case_id"?: string,"checklist_item_id"?: string | null,"client_request_id"?: string,"created_at"?: string,"evidence_id"?: string | null,"finished_at"?: string | null,"id"?: string,"last_error"?: string | null,"locked_at"?: string | null,"locked_by"?: string | null,"max_attempts"?: number,"message_id"?: string | null,"page_count"?: number | null,"requested_by"?: string,"run_after"?: string,"skipped"?: NonNullable<Json>,"source_ids"?: (string)[],"started_at"?: string | null,"status"?: Database["public"]['Enums']["job_status"],"task_id"?: string,"title"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "compiled_pdf_jobs_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "cases"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "compiled_pdf_jobs_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_dashboard"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "compiled_pdf_jobs_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_money"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "compiled_pdf_jobs_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_report_progress"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "compiled_pdf_jobs_evidence_id_fkey"
      columns: ["evidence_id"]
isOneToOne: false
      referencedRelation: "evidence"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "compiled_pdf_jobs_evidence_id_fkey"
      columns: ["evidence_id"]
isOneToOne: false
      referencedRelation: "v_evidence_processing"
      referencedColumns: ["evidence_id"]
    },{
      foreignKeyName: "compiled_pdf_jobs_evidence_id_fkey"
      columns: ["evidence_id"]
isOneToOne: false
      referencedRelation: "v_field_evidence_labels"
      referencedColumns: ["evidence_id"]
    },{
      foreignKeyName: "compiled_pdf_jobs_message_id_fkey"
      columns: ["message_id"]
isOneToOne: false
      referencedRelation: "case_messages"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "compiled_pdf_jobs_requested_by_fkey"
      columns: ["requested_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "compiled_pdf_jobs_requested_by_fkey"
      columns: ["requested_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "compiled_pdf_jobs_task_id_fkey"
      columns: ["task_id"]
isOneToOne: false
      referencedRelation: "tasks"
      referencedColumns: ["id"]
    }
                  ]
                },"crosscheck_acknowledgements": {
                  Row: {
                    "case_id": string,"created_at": string,"created_by": string,"fingerprint": string,"id": string,"note": string
                  }
                  ComputedFields: never
                  Insert: {
                    "case_id": string,"created_at"?: string,"created_by": string,"fingerprint": string,"id"?: string,"note": string
                  }
                  Update: {
                    "case_id"?: string,"created_at"?: string,"created_by"?: string,"fingerprint"?: string,"id"?: string,"note"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "crosscheck_acknowledgements_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "cases"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "crosscheck_acknowledgements_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_dashboard"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "crosscheck_acknowledgements_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_money"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "crosscheck_acknowledgements_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_report_progress"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "crosscheck_acknowledgements_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "crosscheck_acknowledgements_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    }
                  ]
                },"device_outbox_status": {
                  Row: {
                    "device_id": string,"oldest_pending_at": string | null,"pending_bytes": number,"pending_count": number,"profile_id": string,"reported_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "device_id": string,"oldest_pending_at"?: string | null,"pending_bytes": number,"pending_count": number,"profile_id": string,"reported_at"?: string
                  }
                  Update: {
                    "device_id"?: string,"oldest_pending_at"?: string | null,"pending_bytes"?: number,"pending_count"?: number,"profile_id"?: string,"reported_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "device_outbox_status_device_id_fkey"
      columns: ["device_id"]
isOneToOne: true
      referencedRelation: "field_devices"
      referencedColumns: ["device_id"]
    },{
      foreignKeyName: "device_outbox_status_profile_id_fkey"
      columns: ["profile_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "device_outbox_status_profile_id_fkey"
      columns: ["profile_id"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    }
                  ]
                },"device_tokens": {
                  Row: {
                    "platform": string,"token": string,"updated_at": string,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "platform"?: string,"token": string,"updated_at"?: string,"user_id"?: string
                  }
                  Update: {
                    "platform"?: string,"token"?: string,"updated_at"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "device_tokens_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "device_tokens_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    }
                  ]
                },"email_analysis_jobs": {
                  Row: {
                    "attempts": number,"calls": number,"case_id": string,"created_at": string,"email_id": string,"files_labelled": (string)[],"files_sent": (string)[],"files_skipped": NonNullable<Json>,"finished_at": string | null,"id": number,"last_error": string | null,"locked_at": string | null,"locked_by": string | null,"max_attempts": number,"model": string | null,"prompt_version": string | null,"run_after": string,"started_at": string | null,"status": Database["public"]['Enums']["job_status"],"suggestions": number
                  }
                  ComputedFields: never
                  Insert: {
                    "attempts"?: number,"calls"?: number,"case_id": string,"created_at"?: string,"email_id": string,"files_labelled"?: (string)[],"files_sent"?: (string)[],"files_skipped"?: NonNullable<Json>,"finished_at"?: string | null,"id"?: never,"last_error"?: string | null,"locked_at"?: string | null,"locked_by"?: string | null,"max_attempts"?: number,"model"?: string | null,"prompt_version"?: string | null,"run_after"?: string,"started_at"?: string | null,"status"?: Database["public"]['Enums']["job_status"],"suggestions"?: number
                  }
                  Update: {
                    "attempts"?: number,"calls"?: number,"case_id"?: string,"created_at"?: string,"email_id"?: string,"files_labelled"?: (string)[],"files_sent"?: (string)[],"files_skipped"?: NonNullable<Json>,"finished_at"?: string | null,"id"?: never,"last_error"?: string | null,"locked_at"?: string | null,"locked_by"?: string | null,"max_attempts"?: number,"model"?: string | null,"prompt_version"?: string | null,"run_after"?: string,"started_at"?: string | null,"status"?: Database["public"]['Enums']["job_status"],"suggestions"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "email_analysis_jobs_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "cases"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "email_analysis_jobs_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_dashboard"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "email_analysis_jobs_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_money"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "email_analysis_jobs_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_report_progress"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "email_analysis_jobs_email_id_fkey"
      columns: ["email_id"]
isOneToOne: false
      referencedRelation: "emails"
      referencedColumns: ["id"]
    }
                  ]
                },"email_attachments": {
                  Row: {
                    "content_id": string | null,"created_at": string,"email_id": string,"filename": string,"id": string,"is_evidence": boolean,"is_inline": boolean,"mime_type": string | null,"ocr_text": string | null,"sha256": string,"size_bytes": number | null,"storage_path": string
                  }
                  ComputedFields: never
                  Insert: {
                    "content_id"?: string | null,"created_at"?: string,"email_id": string,"filename": string,"id"?: string,"is_evidence"?: boolean,"is_inline"?: boolean,"mime_type"?: string | null,"ocr_text"?: string | null,"sha256": string,"size_bytes"?: number | null,"storage_path": string
                  }
                  Update: {
                    "content_id"?: string | null,"created_at"?: string,"email_id"?: string,"filename"?: string,"id"?: string,"is_evidence"?: boolean,"is_inline"?: boolean,"mime_type"?: string | null,"ocr_text"?: string | null,"sha256"?: string,"size_bytes"?: number | null,"storage_path"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "email_attachments_email_id_fkey"
      columns: ["email_id"]
isOneToOne: false
      referencedRelation: "emails"
      referencedColumns: ["id"]
    }
                  ]
                },"emails": {
                  Row: {
                    "body_text": string | null,"case_id": string | null,"cc_addresses": (string)[],"classification": Database["public"]['Enums']["email_classification"],"created_at": string,"error": string | null,"from_address": string,"from_name": string | null,"gmail_message_id": string,"gmail_thread_id": string | null,"id": string,"in_reply_to": string | null,"insurer_id": string | null,"is_internal": boolean,"parse_notes": (string)[],"parser_version": string | null,"processed_at": string | null,"raw_sha256": string | null,"raw_storage_path": string | null,"received_at": string,"references_ids": (string)[],"retry_alerted_at": string | null,"retry_attempts": number,"retry_claimed_at": string | null,"retry_requested_at": string | null,"retry_requested_by": string | null,"status": Database["public"]['Enums']["email_status"],"subject": string | null,"template_id": string | null,"to_addresses": (string)[]
                  }
                  ComputedFields: never
                  Insert: {
                    "body_text"?: string | null,"case_id"?: string | null,"cc_addresses"?: (string)[],"classification"?: Database["public"]['Enums']["email_classification"],"created_at"?: string,"error"?: string | null,"from_address": string,"from_name"?: string | null,"gmail_message_id": string,"gmail_thread_id"?: string | null,"id"?: string,"in_reply_to"?: string | null,"insurer_id"?: string | null,"is_internal"?: boolean,"parse_notes"?: (string)[],"parser_version"?: string | null,"processed_at"?: string | null,"raw_sha256"?: string | null,"raw_storage_path"?: string | null,"received_at": string,"references_ids"?: (string)[],"retry_alerted_at"?: string | null,"retry_attempts"?: number,"retry_claimed_at"?: string | null,"retry_requested_at"?: string | null,"retry_requested_by"?: string | null,"status"?: Database["public"]['Enums']["email_status"],"subject"?: string | null,"template_id"?: string | null,"to_addresses"?: (string)[]
                  }
                  Update: {
                    "body_text"?: string | null,"case_id"?: string | null,"cc_addresses"?: (string)[],"classification"?: Database["public"]['Enums']["email_classification"],"created_at"?: string,"error"?: string | null,"from_address"?: string,"from_name"?: string | null,"gmail_message_id"?: string,"gmail_thread_id"?: string | null,"id"?: string,"in_reply_to"?: string | null,"insurer_id"?: string | null,"is_internal"?: boolean,"parse_notes"?: (string)[],"parser_version"?: string | null,"processed_at"?: string | null,"raw_sha256"?: string | null,"raw_storage_path"?: string | null,"received_at"?: string,"references_ids"?: (string)[],"retry_alerted_at"?: string | null,"retry_attempts"?: number,"retry_claimed_at"?: string | null,"retry_requested_at"?: string | null,"retry_requested_by"?: string | null,"status"?: Database["public"]['Enums']["email_status"],"subject"?: string | null,"template_id"?: string | null,"to_addresses"?: (string)[]
                  }
                  Relationships: [
                    {
      foreignKeyName: "emails_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "cases"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "emails_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_dashboard"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "emails_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_money"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "emails_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_report_progress"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "emails_insurer_id_fkey"
      columns: ["insurer_id"]
isOneToOne: false
      referencedRelation: "insurers"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "emails_insurer_id_fkey"
      columns: ["insurer_id"]
isOneToOne: false
      referencedRelation: "v_insurer_money"
      referencedColumns: ["insurer_id"]
    },{
      foreignKeyName: "emails_retry_requested_by_fkey"
      columns: ["retry_requested_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "emails_retry_requested_by_fkey"
      columns: ["retry_requested_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "emails_template_id_fkey"
      columns: ["template_id"]
isOneToOne: false
      referencedRelation: "case_templates"
      referencedColumns: ["id"]
    }
                  ]
                },"entities": {
                  Row: {
                    "address": string | null,"city": string | null,"created_at": string,"entity_type": Database["public"]['Enums']["entity_type"],"id": string,"name": string,"phone": string | null,"registration_no": string | null,"state": string | null,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "address"?: string | null,"city"?: string | null,"created_at"?: string,"entity_type": Database["public"]['Enums']["entity_type"],"id"?: string,"name": string,"phone"?: string | null,"registration_no"?: string | null,"state"?: string | null,"updated_at"?: string
                  }
                  Update: {
                    "address"?: string | null,"city"?: string | null,"created_at"?: string,"entity_type"?: Database["public"]['Enums']["entity_type"],"id"?: string,"name"?: string,"phone"?: string | null,"registration_no"?: string | null,"state"?: string | null,"updated_at"?: string
                  }
                  Relationships: [
                    
                  ]
                },"evidence": {
                  Row: {
                    "archive_location": string | null,"archive_sha256_verified": boolean | null,"archived_at": string | null,"capture_place": string | null,"capture_source": Database["public"]['Enums']["capture_source"],"capture_time_source": string | null,"captured_by": string | null,"case_id": string,"checklist_item_id": string | null,"cloud_purged_at": string | null,"content_erased_at": string | null,"content_erased_reason": string | null,"created_at": string,"cropped_out_at": string | null,"deleted_at": string | null,"deleted_by": string | null,"device_captured_at": string | null,"device_info": NonNullable<Json>,"email_attachment_id": string | null,"evidence_type": Database["public"]['Enums']["evidence_type"],"exif": NonNullable<Json>,"flag_reason": string | null,"gps_accuracy_m": number | null,"id": string,"is_flagged": boolean,"latitude": number | null,"longitude": number | null,"media_info": Json | null,"message_id": string | null,"mime_type": string | null,"note_text": string | null,"original_filename": string | null,"recording_duration_ms": number | null,"recording_id": string | null,"recording_part": number | null,"relevance": Database["public"]['Enums']["evidence_relevance"],"relevance_at": string | null,"relevance_by": string | null,"server_received_at": string,"sha256": string | null,"size_bytes": number | null,"storage_backend": string,"storage_path": string | null,"task_id": string | null,"withdrawn_at": string | null,"withdrawn_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "archive_location"?: string | null,"archive_sha256_verified"?: boolean | null,"archived_at"?: string | null,"capture_place"?: string | null,"capture_source": Database["public"]['Enums']["capture_source"],"capture_time_source"?: string | null,"captured_by"?: string | null,"case_id": string,"checklist_item_id"?: string | null,"cloud_purged_at"?: string | null,"content_erased_at"?: string | null,"content_erased_reason"?: string | null,"created_at"?: string,"cropped_out_at"?: string | null,"deleted_at"?: string | null,"deleted_by"?: string | null,"device_captured_at"?: string | null,"device_info"?: NonNullable<Json>,"email_attachment_id"?: string | null,"evidence_type": Database["public"]['Enums']["evidence_type"],"exif"?: NonNullable<Json>,"flag_reason"?: string | null,"gps_accuracy_m"?: number | null,"id"?: string,"is_flagged"?: boolean,"latitude"?: number | null,"longitude"?: number | null,"media_info"?: Json | null,"message_id"?: string | null,"mime_type"?: string | null,"note_text"?: string | null,"original_filename"?: string | null,"recording_duration_ms"?: number | null,"recording_id"?: string | null,"recording_part"?: number | null,"relevance"?: Database["public"]['Enums']["evidence_relevance"],"relevance_at"?: string | null,"relevance_by"?: string | null,"server_received_at"?: string,"sha256"?: string | null,"size_bytes"?: number | null,"storage_backend"?: string,"storage_path"?: string | null,"task_id"?: string | null,"withdrawn_at"?: string | null,"withdrawn_by"?: string | null
                  }
                  Update: {
                    "archive_location"?: string | null,"archive_sha256_verified"?: boolean | null,"archived_at"?: string | null,"capture_place"?: string | null,"capture_source"?: Database["public"]['Enums']["capture_source"],"capture_time_source"?: string | null,"captured_by"?: string | null,"case_id"?: string,"checklist_item_id"?: string | null,"cloud_purged_at"?: string | null,"content_erased_at"?: string | null,"content_erased_reason"?: string | null,"created_at"?: string,"cropped_out_at"?: string | null,"deleted_at"?: string | null,"deleted_by"?: string | null,"device_captured_at"?: string | null,"device_info"?: NonNullable<Json>,"email_attachment_id"?: string | null,"evidence_type"?: Database["public"]['Enums']["evidence_type"],"exif"?: NonNullable<Json>,"flag_reason"?: string | null,"gps_accuracy_m"?: number | null,"id"?: string,"is_flagged"?: boolean,"latitude"?: number | null,"longitude"?: number | null,"media_info"?: Json | null,"message_id"?: string | null,"mime_type"?: string | null,"note_text"?: string | null,"original_filename"?: string | null,"recording_duration_ms"?: number | null,"recording_id"?: string | null,"recording_part"?: number | null,"relevance"?: Database["public"]['Enums']["evidence_relevance"],"relevance_at"?: string | null,"relevance_by"?: string | null,"server_received_at"?: string,"sha256"?: string | null,"size_bytes"?: number | null,"storage_backend"?: string,"storage_path"?: string | null,"task_id"?: string | null,"withdrawn_at"?: string | null,"withdrawn_by"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "evidence_captured_by_fkey"
      columns: ["captured_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "evidence_captured_by_fkey"
      columns: ["captured_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "evidence_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "cases"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "evidence_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_dashboard"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "evidence_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_money"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "evidence_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_report_progress"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "evidence_checklist_item_id_fkey"
      columns: ["checklist_item_id"]
isOneToOne: false
      referencedRelation: "task_checklist_items"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "evidence_checklist_item_id_fkey"
      columns: ["checklist_item_id"]
isOneToOne: false
      referencedRelation: "v_case_checklist"
      referencedColumns: ["checklist_item_id"]
    },{
      foreignKeyName: "evidence_deleted_by_fkey"
      columns: ["deleted_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "evidence_deleted_by_fkey"
      columns: ["deleted_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "evidence_email_attachment_id_fkey"
      columns: ["email_attachment_id"]
isOneToOne: false
      referencedRelation: "email_attachments"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "evidence_message_id_fkey"
      columns: ["message_id"]
isOneToOne: false
      referencedRelation: "case_messages"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "evidence_relevance_by_fkey"
      columns: ["relevance_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "evidence_relevance_by_fkey"
      columns: ["relevance_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "evidence_task_id_fkey"
      columns: ["task_id"]
isOneToOne: false
      referencedRelation: "tasks"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "evidence_withdrawn_by_fkey"
      columns: ["withdrawn_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "evidence_withdrawn_by_fkey"
      columns: ["withdrawn_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    }
                  ]
                },"evidence_categories": {
                  Row: {
                    "code": string,"created_at": string,"default_evidence_type": Database["public"]['Enums']["evidence_type"],"description": string | null,"filename_patterns": (string)[],"id": string,"is_active": boolean,"name": string,"needs_ocr": boolean,"text_patterns": (string)[],"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "code": string,"created_at"?: string,"default_evidence_type"?: Database["public"]['Enums']["evidence_type"],"description"?: string | null,"filename_patterns"?: (string)[],"id"?: string,"is_active"?: boolean,"name": string,"needs_ocr"?: boolean,"text_patterns"?: (string)[],"updated_at"?: string
                  }
                  Update: {
                    "code"?: string,"created_at"?: string,"default_evidence_type"?: Database["public"]['Enums']["evidence_type"],"description"?: string | null,"filename_patterns"?: (string)[],"id"?: string,"is_active"?: boolean,"name"?: string,"needs_ocr"?: boolean,"text_patterns"?: (string)[],"updated_at"?: string
                  }
                  Relationships: [
                    
                  ]
                },"evidence_comments": {
                  Row: {
                    "author_id": string,"body": string,"case_id": string,"client_comment_id": string,"created_at": string,"evidence_id": string,"id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "author_id": string,"body": string,"case_id": string,"client_comment_id": string,"created_at"?: string,"evidence_id": string,"id"?: string
                  }
                  Update: {
                    "author_id"?: string,"body"?: string,"case_id"?: string,"client_comment_id"?: string,"created_at"?: string,"evidence_id"?: string,"id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "evidence_comments_author_id_fkey"
      columns: ["author_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "evidence_comments_author_id_fkey"
      columns: ["author_id"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "evidence_comments_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "cases"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "evidence_comments_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_dashboard"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "evidence_comments_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_money"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "evidence_comments_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_report_progress"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "evidence_comments_evidence_id_fkey"
      columns: ["evidence_id"]
isOneToOne: false
      referencedRelation: "evidence"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "evidence_comments_evidence_id_fkey"
      columns: ["evidence_id"]
isOneToOne: false
      referencedRelation: "v_evidence_processing"
      referencedColumns: ["evidence_id"]
    },{
      foreignKeyName: "evidence_comments_evidence_id_fkey"
      columns: ["evidence_id"]
isOneToOne: false
      referencedRelation: "v_field_evidence_labels"
      referencedColumns: ["evidence_id"]
    }
                  ]
                },"evidence_derivatives": {
                  Row: {
                    "created_at": string,"evidence_id": string,"pixel_height": number | null,"pixel_width": number | null,"sha256": string,"size_bytes": number | null,"storage_path": string,"width": number
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"evidence_id": string,"pixel_height"?: number | null,"pixel_width"?: number | null,"sha256": string,"size_bytes"?: number | null,"storage_path": string,"width": number
                  }
                  Update: {
                    "created_at"?: string,"evidence_id"?: string,"pixel_height"?: number | null,"pixel_width"?: number | null,"sha256"?: string,"size_bytes"?: number | null,"storage_path"?: string,"width"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "evidence_derivatives_evidence_id_fkey"
      columns: ["evidence_id"]
isOneToOne: false
      referencedRelation: "evidence"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "evidence_derivatives_evidence_id_fkey"
      columns: ["evidence_id"]
isOneToOne: false
      referencedRelation: "v_evidence_processing"
      referencedColumns: ["evidence_id"]
    },{
      foreignKeyName: "evidence_derivatives_evidence_id_fkey"
      columns: ["evidence_id"]
isOneToOne: false
      referencedRelation: "v_field_evidence_labels"
      referencedColumns: ["evidence_id"]
    }
                  ]
                },"evidence_field_matches": {
                  Row: {
                    "category_id": string | null,"created_at": string,"evidence_id": string,"field_id": string,"id": string,"model": string,"pipeline_version": string,"score": number
                  }
                  ComputedFields: never
                  Insert: {
                    "category_id"?: string | null,"created_at"?: string,"evidence_id": string,"field_id": string,"id"?: string,"model": string,"pipeline_version"?: string,"score": number
                  }
                  Update: {
                    "category_id"?: string | null,"created_at"?: string,"evidence_id"?: string,"field_id"?: string,"id"?: string,"model"?: string,"pipeline_version"?: string,"score"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "evidence_field_matches_category_id_fkey"
      columns: ["category_id"]
isOneToOne: false
      referencedRelation: "evidence_categories"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "evidence_field_matches_evidence_id_fkey"
      columns: ["evidence_id"]
isOneToOne: false
      referencedRelation: "evidence"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "evidence_field_matches_evidence_id_fkey"
      columns: ["evidence_id"]
isOneToOne: false
      referencedRelation: "v_evidence_processing"
      referencedColumns: ["evidence_id"]
    },{
      foreignKeyName: "evidence_field_matches_evidence_id_fkey"
      columns: ["evidence_id"]
isOneToOne: false
      referencedRelation: "v_field_evidence_labels"
      referencedColumns: ["evidence_id"]
    },{
      foreignKeyName: "evidence_field_matches_field_id_fkey"
      columns: ["field_id"]
isOneToOne: false
      referencedRelation: "case_template_fields"
      referencedColumns: ["id"]
    }
                  ]
                },"evidence_labels": {
                  Row: {
                    "category_id": string,"confidence": number | null,"created_at": string,"created_by": string | null,"description": string | null,"detail_reason": string | null,"details": Json | null,"evidence_id": string,"id": string,"intention_answered": string | null,"intention_note": string | null,"is_active": boolean,"model": string | null,"needs_detail": boolean | null,"pipeline_version": string | null,"source": Database["public"]['Enums']["label_source"],"transcript": string | null,"transcript_en": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "category_id": string,"confidence"?: number | null,"created_at"?: string,"created_by"?: string | null,"description"?: string | null,"detail_reason"?: string | null,"details"?: Json | null,"evidence_id": string,"id"?: string,"intention_answered"?: string | null,"intention_note"?: string | null,"is_active"?: boolean,"model"?: string | null,"needs_detail"?: boolean | null,"pipeline_version"?: string | null,"source": Database["public"]['Enums']["label_source"],"transcript"?: string | null,"transcript_en"?: string | null
                  }
                  Update: {
                    "category_id"?: string,"confidence"?: number | null,"created_at"?: string,"created_by"?: string | null,"description"?: string | null,"detail_reason"?: string | null,"details"?: Json | null,"evidence_id"?: string,"id"?: string,"intention_answered"?: string | null,"intention_note"?: string | null,"is_active"?: boolean,"model"?: string | null,"needs_detail"?: boolean | null,"pipeline_version"?: string | null,"source"?: Database["public"]['Enums']["label_source"],"transcript"?: string | null,"transcript_en"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "evidence_labels_category_id_fkey"
      columns: ["category_id"]
isOneToOne: false
      referencedRelation: "evidence_categories"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "evidence_labels_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "evidence_labels_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "evidence_labels_evidence_id_fkey"
      columns: ["evidence_id"]
isOneToOne: false
      referencedRelation: "evidence"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "evidence_labels_evidence_id_fkey"
      columns: ["evidence_id"]
isOneToOne: false
      referencedRelation: "v_evidence_processing"
      referencedColumns: ["evidence_id"]
    },{
      foreignKeyName: "evidence_labels_evidence_id_fkey"
      columns: ["evidence_id"]
isOneToOne: false
      referencedRelation: "v_field_evidence_labels"
      referencedColumns: ["evidence_id"]
    }
                  ]
                },"evidence_location_checks": {
                  Row: {
                    "case_id": string,"created_at": string,"evidence_id": string,"location_mocked": boolean,"network_at": string | null,"network_city": string | null,"network_country": string | null,"network_distance_km": number | null,"network_far": boolean,"network_lat": number | null,"network_lon": number | null,"network_org": string | null,"network_region": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "case_id": string,"created_at"?: string,"evidence_id": string,"location_mocked"?: boolean,"network_at"?: string | null,"network_city"?: string | null,"network_country"?: string | null,"network_distance_km"?: number | null,"network_far"?: boolean,"network_lat"?: number | null,"network_lon"?: number | null,"network_org"?: string | null,"network_region"?: string | null
                  }
                  Update: {
                    "case_id"?: string,"created_at"?: string,"evidence_id"?: string,"location_mocked"?: boolean,"network_at"?: string | null,"network_city"?: string | null,"network_country"?: string | null,"network_distance_km"?: number | null,"network_far"?: boolean,"network_lat"?: number | null,"network_lon"?: number | null,"network_org"?: string | null,"network_region"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "evidence_location_checks_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "cases"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "evidence_location_checks_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_dashboard"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "evidence_location_checks_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_money"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "evidence_location_checks_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_report_progress"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "evidence_location_checks_evidence_id_fkey"
      columns: ["evidence_id"]
isOneToOne: true
      referencedRelation: "evidence"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "evidence_location_checks_evidence_id_fkey"
      columns: ["evidence_id"]
isOneToOne: true
      referencedRelation: "v_evidence_processing"
      referencedColumns: ["evidence_id"]
    },{
      foreignKeyName: "evidence_location_checks_evidence_id_fkey"
      columns: ["evidence_id"]
isOneToOne: true
      referencedRelation: "v_field_evidence_labels"
      referencedColumns: ["evidence_id"]
    }
                  ]
                },"evidence_ocr": {
                  Row: {
                    "blocks": NonNullable<Json>,"created_at": string,"created_by": string | null,"engine": string,"engine_version": string | null,"evidence_id": string,"id": string,"is_current": boolean,"lang": string | null,"mean_confidence": number | null,"page_no": number,"source_width": number | null,"summary": string | null,"text": string
                  }
                  ComputedFields: never
                  Insert: {
                    "blocks"?: NonNullable<Json>,"created_at"?: string,"created_by"?: string | null,"engine": string,"engine_version"?: string | null,"evidence_id": string,"id"?: string,"is_current"?: boolean,"lang"?: string | null,"mean_confidence"?: number | null,"page_no"?: number,"source_width"?: number | null,"summary"?: string | null,"text": string
                  }
                  Update: {
                    "blocks"?: NonNullable<Json>,"created_at"?: string,"created_by"?: string | null,"engine"?: string,"engine_version"?: string | null,"evidence_id"?: string,"id"?: string,"is_current"?: boolean,"lang"?: string | null,"mean_confidence"?: number | null,"page_no"?: number,"source_width"?: number | null,"summary"?: string | null,"text"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "evidence_ocr_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "evidence_ocr_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "evidence_ocr_evidence_id_fkey"
      columns: ["evidence_id"]
isOneToOne: false
      referencedRelation: "evidence"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "evidence_ocr_evidence_id_fkey"
      columns: ["evidence_id"]
isOneToOne: false
      referencedRelation: "v_evidence_processing"
      referencedColumns: ["evidence_id"]
    },{
      foreignKeyName: "evidence_ocr_evidence_id_fkey"
      columns: ["evidence_id"]
isOneToOne: false
      referencedRelation: "v_field_evidence_labels"
      referencedColumns: ["evidence_id"]
    }
                  ]
                },"evidence_removals": {
                  Row: {
                    "action": string,"actor_id": string,"case_id": string,"client_request_id": string | null,"created_at": string,"evidence_id": string,"id": string,"reason": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "action": string,"actor_id": string,"case_id": string,"client_request_id"?: string | null,"created_at"?: string,"evidence_id": string,"id"?: string,"reason"?: string | null
                  }
                  Update: {
                    "action"?: string,"actor_id"?: string,"case_id"?: string,"client_request_id"?: string | null,"created_at"?: string,"evidence_id"?: string,"id"?: string,"reason"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "evidence_removals_actor_id_fkey"
      columns: ["actor_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "evidence_removals_actor_id_fkey"
      columns: ["actor_id"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "evidence_removals_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "cases"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "evidence_removals_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_dashboard"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "evidence_removals_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_money"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "evidence_removals_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_report_progress"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "evidence_removals_evidence_id_fkey"
      columns: ["evidence_id"]
isOneToOne: false
      referencedRelation: "evidence"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "evidence_removals_evidence_id_fkey"
      columns: ["evidence_id"]
isOneToOne: false
      referencedRelation: "v_evidence_processing"
      referencedColumns: ["evidence_id"]
    },{
      foreignKeyName: "evidence_removals_evidence_id_fkey"
      columns: ["evidence_id"]
isOneToOne: false
      referencedRelation: "v_field_evidence_labels"
      referencedColumns: ["evidence_id"]
    }
                  ]
                },"evidence_sources": {
                  Row: {
                    "case_id": string,"compiled_evidence_id": string,"created_at": string,"page_no": number,"source_evidence_id": string,"variant": string
                  }
                  ComputedFields: never
                  Insert: {
                    "case_id": string,"compiled_evidence_id": string,"created_at"?: string,"page_no": number,"source_evidence_id": string,"variant": string
                  }
                  Update: {
                    "case_id"?: string,"compiled_evidence_id"?: string,"created_at"?: string,"page_no"?: number,"source_evidence_id"?: string,"variant"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "evidence_sources_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "cases"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "evidence_sources_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_dashboard"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "evidence_sources_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_money"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "evidence_sources_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_report_progress"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "evidence_sources_compiled_evidence_id_fkey"
      columns: ["compiled_evidence_id"]
isOneToOne: false
      referencedRelation: "evidence"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "evidence_sources_compiled_evidence_id_fkey"
      columns: ["compiled_evidence_id"]
isOneToOne: false
      referencedRelation: "v_evidence_processing"
      referencedColumns: ["evidence_id"]
    },{
      foreignKeyName: "evidence_sources_compiled_evidence_id_fkey"
      columns: ["compiled_evidence_id"]
isOneToOne: false
      referencedRelation: "v_field_evidence_labels"
      referencedColumns: ["evidence_id"]
    },{
      foreignKeyName: "evidence_sources_source_evidence_id_fkey"
      columns: ["source_evidence_id"]
isOneToOne: false
      referencedRelation: "evidence"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "evidence_sources_source_evidence_id_fkey"
      columns: ["source_evidence_id"]
isOneToOne: false
      referencedRelation: "v_evidence_processing"
      referencedColumns: ["evidence_id"]
    },{
      foreignKeyName: "evidence_sources_source_evidence_id_fkey"
      columns: ["source_evidence_id"]
isOneToOne: false
      referencedRelation: "v_field_evidence_labels"
      referencedColumns: ["evidence_id"]
    }
                  ]
                },"fe_agreement_details": {
                  Row: {
                    "aadhaar_last4": string,"address": string,"confirmed_by": string,"created_at": string,"dob": string,"father_or_spouse_name": string | null,"full_name": string,"id": string,"pan_no": string,"seq": number,"start_date": string | null,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "aadhaar_last4": string,"address": string,"confirmed_by": string,"created_at"?: string,"dob": string,"father_or_spouse_name"?: string | null,"full_name": string,"id"?: string,"pan_no": string,"seq"?: never,"start_date"?: string | null,"user_id": string
                  }
                  Update: {
                    "aadhaar_last4"?: string,"address"?: string,"confirmed_by"?: string,"created_at"?: string,"dob"?: string,"father_or_spouse_name"?: string | null,"full_name"?: string,"id"?: string,"pan_no"?: string,"seq"?: never,"start_date"?: string | null,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "fe_agreement_details_confirmed_by_fkey"
      columns: ["confirmed_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fe_agreement_details_confirmed_by_fkey"
      columns: ["confirmed_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "fe_agreement_details_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fe_agreement_details_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    }
                  ]
                },"fe_agreement_templates": {
                  Row: {
                    "active": boolean,"id": string,"key": string,"layout": NonNullable<Json>,"loaded_at": string,"version": number
                  }
                  ComputedFields: never
                  Insert: {
                    "active"?: boolean,"id"?: string,"key": string,"layout": NonNullable<Json>,"loaded_at"?: string,"version": number
                  }
                  Update: {
                    "active"?: boolean,"id"?: string,"key"?: string,"layout"?: NonNullable<Json>,"loaded_at"?: string,"version"?: number
                  }
                  Relationships: [
                    
                  ]
                },"fe_agreements": {
                  Row: {
                    "created_at": string,"details_id": string,"generated_by": string,"id": string,"mime": string,"page_code": string,"page_count": number,"r2_key": string,"released_at": string | null,"released_by": string | null,"sha256": string,"size_bytes": number,"template_key": string,"template_version": number,"user_id": string,"version": number,"withdraw_reason": string | null,"withdrawn_at": string | null,"withdrawn_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"details_id": string,"generated_by": string,"id"?: string,"mime"?: string,"page_code": string,"page_count": number,"r2_key": string,"released_at"?: string | null,"released_by"?: string | null,"sha256": string,"size_bytes": number,"template_key": string,"template_version": number,"user_id": string,"version": number,"withdraw_reason"?: string | null,"withdrawn_at"?: string | null,"withdrawn_by"?: string | null
                  }
                  Update: {
                    "created_at"?: string,"details_id"?: string,"generated_by"?: string,"id"?: string,"mime"?: string,"page_code"?: string,"page_count"?: number,"r2_key"?: string,"released_at"?: string | null,"released_by"?: string | null,"sha256"?: string,"size_bytes"?: number,"template_key"?: string,"template_version"?: number,"user_id"?: string,"version"?: number,"withdraw_reason"?: string | null,"withdrawn_at"?: string | null,"withdrawn_by"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "fe_agreements_details_id_fkey"
      columns: ["details_id"]
isOneToOne: false
      referencedRelation: "fe_agreement_details"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fe_agreements_generated_by_fkey"
      columns: ["generated_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fe_agreements_generated_by_fkey"
      columns: ["generated_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "fe_agreements_released_by_fkey"
      columns: ["released_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fe_agreements_released_by_fkey"
      columns: ["released_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "fe_agreements_template_key_template_version_fkey"
      columns: ["template_key","template_version"]
isOneToOne: false
      referencedRelation: "fe_agreement_templates"
      referencedColumns: ["key","version"]
    },{
      foreignKeyName: "fe_agreements_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fe_agreements_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "fe_agreements_withdrawn_by_fkey"
      columns: ["withdrawn_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fe_agreements_withdrawn_by_fkey"
      columns: ["withdrawn_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    }
                  ]
                },"fe_fees": {
                  Row: {
                    "amount_paise": number,"case_id": string,"created_at": string,"created_by": string,"fe_user_id": string,"id": string,"note": string | null,"updated_at": string,"updated_by": string
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_paise": number,"case_id": string,"created_at"?: string,"created_by": string,"fe_user_id": string,"id"?: string,"note"?: string | null,"updated_at"?: string,"updated_by": string
                  }
                  Update: {
                    "amount_paise"?: number,"case_id"?: string,"created_at"?: string,"created_by"?: string,"fe_user_id"?: string,"id"?: string,"note"?: string | null,"updated_at"?: string,"updated_by"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "fe_fees_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "cases"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fe_fees_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_dashboard"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fe_fees_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_money"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "fe_fees_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_report_progress"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "fe_fees_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fe_fees_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "fe_fees_fe_user_id_fkey"
      columns: ["fe_user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fe_fees_fe_user_id_fkey"
      columns: ["fe_user_id"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "fe_fees_updated_by_fkey"
      columns: ["updated_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fe_fees_updated_by_fkey"
      columns: ["updated_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    }
                  ]
                },"fe_id_photos": {
                  Row: {
                    "client_photo_id": string,"consent_at": string | null,"created_at": string,"decision": string | null,"id": string,"kind": string,"mime": string,"ocr_at": string | null,"ocr_blocks": Json | null,"ocr_source_width": number | null,"ocr_text": string | null,"r2_key": string,"reason": string | null,"reviewed_at": string | null,"reviewed_by": string | null,"sha256": string,"size_bytes": number,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "client_photo_id": string,"consent_at"?: string | null,"created_at"?: string,"decision"?: string | null,"id"?: string,"kind": string,"mime": string,"ocr_at"?: string | null,"ocr_blocks"?: Json | null,"ocr_source_width"?: number | null,"ocr_text"?: string | null,"r2_key": string,"reason"?: string | null,"reviewed_at"?: string | null,"reviewed_by"?: string | null,"sha256": string,"size_bytes": number,"user_id": string
                  }
                  Update: {
                    "client_photo_id"?: string,"consent_at"?: string | null,"created_at"?: string,"decision"?: string | null,"id"?: string,"kind"?: string,"mime"?: string,"ocr_at"?: string | null,"ocr_blocks"?: Json | null,"ocr_source_width"?: number | null,"ocr_text"?: string | null,"r2_key"?: string,"reason"?: string | null,"reviewed_at"?: string | null,"reviewed_by"?: string | null,"sha256"?: string,"size_bytes"?: number,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "fe_id_photos_reviewed_by_fkey"
      columns: ["reviewed_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fe_id_photos_reviewed_by_fkey"
      columns: ["reviewed_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "fe_id_photos_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fe_id_photos_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    }
                  ]
                },"fe_payment_events": {
                  Row: {
                    "at": string,"by": string,"id": number,"kind": Database["public"]['Enums']["fe_payment_event_kind"],"note": string | null,"payment_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "at"?: string,"by": string,"id"?: never,"kind": Database["public"]['Enums']["fe_payment_event_kind"],"note"?: string | null,"payment_id": string
                  }
                  Update: {
                    "at"?: string,"by"?: string,"id"?: never,"kind"?: Database["public"]['Enums']["fe_payment_event_kind"],"note"?: string | null,"payment_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "fe_payment_events_by_fkey"
      columns: ["by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fe_payment_events_by_fkey"
      columns: ["by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "fe_payment_events_payment_id_fkey"
      columns: ["payment_id"]
isOneToOne: false
      referencedRelation: "fe_payments"
      referencedColumns: ["id"]
    }
                  ]
                },"fe_payments": {
                  Row: {
                    "amount_paise": number,"case_id": string,"client_request_id": string,"created_at": string,"created_by": string,"fe_user_id": string,"id": string,"method": Database["public"]['Enums']["fe_payment_method"],"note": string | null,"paid_on": string,"proof_path": string | null,"status": Database["public"]['Enums']["fe_payment_status"],"transaction_ref": string | null,"void_reason": string | null,"voided_at": string | null,"voided_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_paise": number,"case_id": string,"client_request_id": string,"created_at"?: string,"created_by": string,"fe_user_id": string,"id": string,"method": Database["public"]['Enums']["fe_payment_method"],"note"?: string | null,"paid_on": string,"proof_path"?: string | null,"status"?: Database["public"]['Enums']["fe_payment_status"],"transaction_ref"?: string | null,"void_reason"?: string | null,"voided_at"?: string | null,"voided_by"?: string | null
                  }
                  Update: {
                    "amount_paise"?: number,"case_id"?: string,"client_request_id"?: string,"created_at"?: string,"created_by"?: string,"fe_user_id"?: string,"id"?: string,"method"?: Database["public"]['Enums']["fe_payment_method"],"note"?: string | null,"paid_on"?: string,"proof_path"?: string | null,"status"?: Database["public"]['Enums']["fe_payment_status"],"transaction_ref"?: string | null,"void_reason"?: string | null,"voided_at"?: string | null,"voided_by"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "fe_payments_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "cases"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fe_payments_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_dashboard"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fe_payments_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_money"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "fe_payments_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_report_progress"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "fe_payments_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fe_payments_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "fe_payments_fe_user_id_fkey"
      columns: ["fe_user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fe_payments_fe_user_id_fkey"
      columns: ["fe_user_id"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "fe_payments_voided_by_fkey"
      columns: ["voided_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fe_payments_voided_by_fkey"
      columns: ["voided_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    }
                  ]
                },"fe_signed_copies": {
                  Row: {
                    "agreement_id": string,"client_copy_id": string,"created_at": string,"finished_at": string | null,"id": string,"mime": string | null,"pdf_recorded_at": string | null,"r2_key": string | null,"reason": string | null,"review_decision": string | null,"reviewed_at": string | null,"reviewed_by": string | null,"sha256": string | null,"size_bytes": number | null,"source": string,"uploaded_by": string,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "agreement_id": string,"client_copy_id": string,"created_at"?: string,"finished_at"?: string | null,"id": string,"mime"?: string | null,"pdf_recorded_at"?: string | null,"r2_key"?: string | null,"reason"?: string | null,"review_decision"?: string | null,"reviewed_at"?: string | null,"reviewed_by"?: string | null,"sha256"?: string | null,"size_bytes"?: number | null,"source": string,"uploaded_by": string,"user_id": string
                  }
                  Update: {
                    "agreement_id"?: string,"client_copy_id"?: string,"created_at"?: string,"finished_at"?: string | null,"id"?: string,"mime"?: string | null,"pdf_recorded_at"?: string | null,"r2_key"?: string | null,"reason"?: string | null,"review_decision"?: string | null,"reviewed_at"?: string | null,"reviewed_by"?: string | null,"sha256"?: string | null,"size_bytes"?: number | null,"source"?: string,"uploaded_by"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "fe_signed_copies_agreement_id_fkey"
      columns: ["agreement_id"]
isOneToOne: false
      referencedRelation: "fe_agreements"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fe_signed_copies_reviewed_by_fkey"
      columns: ["reviewed_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fe_signed_copies_reviewed_by_fkey"
      columns: ["reviewed_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "fe_signed_copies_uploaded_by_fkey"
      columns: ["uploaded_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fe_signed_copies_uploaded_by_fkey"
      columns: ["uploaded_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "fe_signed_copies_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fe_signed_copies_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    }
                  ]
                },"fe_signed_copy_jobs": {
                  Row: {
                    "attempts": number,"copy_id": string,"created_at": string,"error": string | null,"finished_at": string | null,"id": string,"lease_until": string | null,"max_attempts": number,"run_after": string,"started_at": string | null,"status": string,"user_id": string,"worker": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "attempts"?: number,"copy_id": string,"created_at"?: string,"error"?: string | null,"finished_at"?: string | null,"id"?: string,"lease_until"?: string | null,"max_attempts"?: number,"run_after"?: string,"started_at"?: string | null,"status"?: string,"user_id": string,"worker"?: string | null
                  }
                  Update: {
                    "attempts"?: number,"copy_id"?: string,"created_at"?: string,"error"?: string | null,"finished_at"?: string | null,"id"?: string,"lease_until"?: string | null,"max_attempts"?: number,"run_after"?: string,"started_at"?: string | null,"status"?: string,"user_id"?: string,"worker"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "fe_signed_copy_jobs_copy_id_fkey"
      columns: ["copy_id"]
isOneToOne: true
      referencedRelation: "fe_signed_copies"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fe_signed_copy_jobs_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fe_signed_copy_jobs_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    }
                  ]
                },"fe_signed_pages": {
                  Row: {
                    "code_read": string | null,"copy_id": string,"created_at": string,"id": string,"mime": string,"page_no": number,"r2_key": string,"sha256": string,"size_bytes": number,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "code_read"?: string | null,"copy_id": string,"created_at"?: string,"id"?: string,"mime": string,"page_no": number,"r2_key": string,"sha256": string,"size_bytes": number,"user_id": string
                  }
                  Update: {
                    "code_read"?: string | null,"copy_id"?: string,"created_at"?: string,"id"?: string,"mime"?: string,"page_no"?: number,"r2_key"?: string,"sha256"?: string,"size_bytes"?: number,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "fe_signed_pages_copy_id_fkey"
      columns: ["copy_id"]
isOneToOne: false
      referencedRelation: "fe_signed_copies"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fe_signed_pages_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "fe_signed_pages_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    }
                  ]
                },"field_devices": {
                  Row: {
                    "device_id": string,"finished_at": string | null,"platform": string,"profile_id": string,"registered_at": string,"rotated_at": string | null,"secret_sha256": string
                  }
                  ComputedFields: never
                  Insert: {
                    "device_id": string,"finished_at"?: string | null,"platform"?: string,"profile_id": string,"registered_at"?: string,"rotated_at"?: string | null,"secret_sha256": string
                  }
                  Update: {
                    "device_id"?: string,"finished_at"?: string | null,"platform"?: string,"profile_id"?: string,"registered_at"?: string,"rotated_at"?: string | null,"secret_sha256"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "field_devices_profile_id_fkey"
      columns: ["profile_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "field_devices_profile_id_fkey"
      columns: ["profile_id"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    }
                  ]
                },"field_suggestions": {
                  Row: {
                    "block_index": number | null,"confidence": number | null,"created_at": string,"decided_at": string | null,"decided_by": string | null,"evidence_id": string,"field_id": string,"id": string,"ocr_id": string | null,"source": Database["public"]['Enums']["label_source"],"status": Database["public"]['Enums']["suggestion_status"],"value": string
                  }
                  ComputedFields: never
                  Insert: {
                    "block_index"?: number | null,"confidence"?: number | null,"created_at"?: string,"decided_at"?: string | null,"decided_by"?: string | null,"evidence_id": string,"field_id": string,"id"?: string,"ocr_id"?: string | null,"source"?: Database["public"]['Enums']["label_source"],"status"?: Database["public"]['Enums']["suggestion_status"],"value": string
                  }
                  Update: {
                    "block_index"?: number | null,"confidence"?: number | null,"created_at"?: string,"decided_at"?: string | null,"decided_by"?: string | null,"evidence_id"?: string,"field_id"?: string,"id"?: string,"ocr_id"?: string | null,"source"?: Database["public"]['Enums']["label_source"],"status"?: Database["public"]['Enums']["suggestion_status"],"value"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "field_suggestions_decided_by_fkey"
      columns: ["decided_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "field_suggestions_decided_by_fkey"
      columns: ["decided_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "field_suggestions_evidence_id_fkey"
      columns: ["evidence_id"]
isOneToOne: false
      referencedRelation: "evidence"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "field_suggestions_evidence_id_fkey"
      columns: ["evidence_id"]
isOneToOne: false
      referencedRelation: "v_evidence_processing"
      referencedColumns: ["evidence_id"]
    },{
      foreignKeyName: "field_suggestions_evidence_id_fkey"
      columns: ["evidence_id"]
isOneToOne: false
      referencedRelation: "v_field_evidence_labels"
      referencedColumns: ["evidence_id"]
    },{
      foreignKeyName: "field_suggestions_field_id_fkey"
      columns: ["field_id"]
isOneToOne: false
      referencedRelation: "case_template_fields"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "field_suggestions_ocr_id_fkey"
      columns: ["ocr_id"]
isOneToOne: false
      referencedRelation: "evidence_ocr"
      referencedColumns: ["id"]
    }
                  ]
                },"insurer_receipt_allocations": {
                  Row: {
                    "amount_paise": number,"case_id": string,"created_at": string,"created_by": string,"id": string,"receipt_id": string,"voided_at": string | null,"voided_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_paise": number,"case_id": string,"created_at"?: string,"created_by": string,"id"?: string,"receipt_id": string,"voided_at"?: string | null,"voided_by"?: string | null
                  }
                  Update: {
                    "amount_paise"?: number,"case_id"?: string,"created_at"?: string,"created_by"?: string,"id"?: string,"receipt_id"?: string,"voided_at"?: string | null,"voided_by"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "insurer_receipt_allocations_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "cases"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "insurer_receipt_allocations_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_dashboard"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "insurer_receipt_allocations_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_money"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "insurer_receipt_allocations_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_report_progress"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "insurer_receipt_allocations_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "insurer_receipt_allocations_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "insurer_receipt_allocations_receipt_id_fkey"
      columns: ["receipt_id"]
isOneToOne: false
      referencedRelation: "insurer_receipts"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "insurer_receipt_allocations_receipt_id_fkey"
      columns: ["receipt_id"]
isOneToOne: false
      referencedRelation: "v_insurer_receipts"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "insurer_receipt_allocations_voided_by_fkey"
      columns: ["voided_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "insurer_receipt_allocations_voided_by_fkey"
      columns: ["voided_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    }
                  ]
                },"insurer_receipts": {
                  Row: {
                    "amount_paise": number,"client_request_id": string,"created_at": string,"created_by": string,"id": string,"insurer_id": string,"method": Database["public"]['Enums']["fe_payment_method"],"note": string | null,"proof_path": string | null,"received_on": string,"tds_paise": number,"transaction_ref": string | null,"void_reason": string | null,"voided_at": string | null,"voided_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_paise": number,"client_request_id": string,"created_at"?: string,"created_by": string,"id": string,"insurer_id": string,"method": Database["public"]['Enums']["fe_payment_method"],"note"?: string | null,"proof_path"?: string | null,"received_on": string,"tds_paise"?: number,"transaction_ref"?: string | null,"void_reason"?: string | null,"voided_at"?: string | null,"voided_by"?: string | null
                  }
                  Update: {
                    "amount_paise"?: number,"client_request_id"?: string,"created_at"?: string,"created_by"?: string,"id"?: string,"insurer_id"?: string,"method"?: Database["public"]['Enums']["fe_payment_method"],"note"?: string | null,"proof_path"?: string | null,"received_on"?: string,"tds_paise"?: number,"transaction_ref"?: string | null,"void_reason"?: string | null,"voided_at"?: string | null,"voided_by"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "insurer_receipts_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "insurer_receipts_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "insurer_receipts_insurer_id_fkey"
      columns: ["insurer_id"]
isOneToOne: false
      referencedRelation: "insurers"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "insurer_receipts_insurer_id_fkey"
      columns: ["insurer_id"]
isOneToOne: false
      referencedRelation: "v_insurer_money"
      referencedColumns: ["insurer_id"]
    },{
      foreignKeyName: "insurer_receipts_voided_by_fkey"
      columns: ["voided_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "insurer_receipts_voided_by_fkey"
      columns: ["voided_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    }
                  ]
                },"insurers": {
                  Row: {
                    "code": string,"created_at": string,"extraction_hints": NonNullable<Json>,"id": string,"is_active": boolean,"name": string,"portal_url": string | null,"reply_to_email": string | null,"report_template_path": string | null,"sender_domains": (string)[],"submission_channel": Database["public"]['Enums']["submission_channel"],"tat_days": number,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "code": string,"created_at"?: string,"extraction_hints"?: NonNullable<Json>,"id"?: string,"is_active"?: boolean,"name": string,"portal_url"?: string | null,"reply_to_email"?: string | null,"report_template_path"?: string | null,"sender_domains"?: (string)[],"submission_channel"?: Database["public"]['Enums']["submission_channel"],"tat_days"?: number,"updated_at"?: string
                  }
                  Update: {
                    "code"?: string,"created_at"?: string,"extraction_hints"?: NonNullable<Json>,"id"?: string,"is_active"?: boolean,"name"?: string,"portal_url"?: string | null,"reply_to_email"?: string | null,"report_template_path"?: string | null,"sender_domains"?: (string)[],"submission_channel"?: Database["public"]['Enums']["submission_channel"],"tat_days"?: number,"updated_at"?: string
                  }
                  Relationships: [
                    
                  ]
                },"intake_extractions": {
                  Row: {
                    "case_id": string | null,"created_at": string,"email_id": string,"extracted": NonNullable<Json>,"field_confidence": NonNullable<Json>,"id": string,"missing_required": (string)[],"model": string,"parser_action": string | null,"reject_reason": string | null,"reviewed_at": string | null,"reviewed_by": string | null,"status": Database["public"]['Enums']["extraction_status"],"template_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "case_id"?: string | null,"created_at"?: string,"email_id": string,"extracted": NonNullable<Json>,"field_confidence"?: NonNullable<Json>,"id"?: string,"missing_required"?: (string)[],"model": string,"parser_action"?: string | null,"reject_reason"?: string | null,"reviewed_at"?: string | null,"reviewed_by"?: string | null,"status"?: Database["public"]['Enums']["extraction_status"],"template_id"?: string | null
                  }
                  Update: {
                    "case_id"?: string | null,"created_at"?: string,"email_id"?: string,"extracted"?: NonNullable<Json>,"field_confidence"?: NonNullable<Json>,"id"?: string,"missing_required"?: (string)[],"model"?: string,"parser_action"?: string | null,"reject_reason"?: string | null,"reviewed_at"?: string | null,"reviewed_by"?: string | null,"status"?: Database["public"]['Enums']["extraction_status"],"template_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "intake_extractions_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "cases"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "intake_extractions_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_dashboard"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "intake_extractions_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_money"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "intake_extractions_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_report_progress"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "intake_extractions_email_id_fkey"
      columns: ["email_id"]
isOneToOne: false
      referencedRelation: "emails"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "intake_extractions_reviewed_by_fkey"
      columns: ["reviewed_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "intake_extractions_reviewed_by_fkey"
      columns: ["reviewed_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "intake_extractions_template_id_fkey"
      columns: ["template_id"]
isOneToOne: false
      referencedRelation: "case_templates"
      referencedColumns: ["id"]
    }
                  ]
                },"location_points": {
                  Row: {
                    "accuracy_m": number | null,"battery_pct": number | null,"client_point_id": string,"device_id": string,"end_note": string | null,"end_reason": string | null,"id": number,"kind": Database["public"]['Enums']["location_point_kind"],"lat": number | null,"lon": number | null,"mocked": boolean | null,"profile_id": string,"received_at": string,"recorded_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "accuracy_m"?: number | null,"battery_pct"?: number | null,"client_point_id": string,"device_id": string,"end_note"?: string | null,"end_reason"?: string | null,"id"?: never,"kind": Database["public"]['Enums']["location_point_kind"],"lat"?: number | null,"lon"?: number | null,"mocked"?: boolean | null,"profile_id": string,"received_at"?: string,"recorded_at": string
                  }
                  Update: {
                    "accuracy_m"?: number | null,"battery_pct"?: number | null,"client_point_id"?: string,"device_id"?: string,"end_note"?: string | null,"end_reason"?: string | null,"id"?: never,"kind"?: Database["public"]['Enums']["location_point_kind"],"lat"?: number | null,"lon"?: number | null,"mocked"?: boolean | null,"profile_id"?: string,"received_at"?: string,"recorded_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "location_points_profile_id_fkey"
      columns: ["profile_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "location_points_profile_id_fkey"
      columns: ["profile_id"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    }
                  ]
                },"mail_field_suggestions": {
                  Row: {
                    "action": string,"case_id": string,"category_id": string | null,"checklist_item_id": string | null,"created_at": string,"decided_at": string | null,"decided_by": string | null,"decision": string | null,"dedupe_key": string,"duplicate_of_item_id": string | null,"email_id": string,"id": string,"job_id": number,"model": string,"position": number,"prompt_version": string,"reason": string,"task_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "action": string,"case_id": string,"category_id"?: string | null,"checklist_item_id"?: string | null,"created_at"?: string,"decided_at"?: string | null,"decided_by"?: string | null,"decision"?: string | null,"dedupe_key": string,"duplicate_of_item_id"?: string | null,"email_id": string,"id"?: string,"job_id": number,"model": string,"position": number,"prompt_version": string,"reason": string,"task_id"?: string | null
                  }
                  Update: {
                    "action"?: string,"case_id"?: string,"category_id"?: string | null,"checklist_item_id"?: string | null,"created_at"?: string,"decided_at"?: string | null,"decided_by"?: string | null,"decision"?: string | null,"dedupe_key"?: string,"duplicate_of_item_id"?: string | null,"email_id"?: string,"id"?: string,"job_id"?: number,"model"?: string,"position"?: number,"prompt_version"?: string,"reason"?: string,"task_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "mail_field_suggestions_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "cases"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "mail_field_suggestions_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_dashboard"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "mail_field_suggestions_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_money"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "mail_field_suggestions_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_report_progress"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "mail_field_suggestions_category_id_fkey"
      columns: ["category_id"]
isOneToOne: false
      referencedRelation: "evidence_categories"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "mail_field_suggestions_decided_by_fkey"
      columns: ["decided_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "mail_field_suggestions_decided_by_fkey"
      columns: ["decided_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "mail_field_suggestions_duplicate_of_item_id_fkey"
      columns: ["duplicate_of_item_id"]
isOneToOne: false
      referencedRelation: "checklist_template_items"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "mail_field_suggestions_email_id_fkey"
      columns: ["email_id"]
isOneToOne: false
      referencedRelation: "emails"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "mail_field_suggestions_job_id_fkey"
      columns: ["job_id"]
isOneToOne: false
      referencedRelation: "email_analysis_jobs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "mail_field_suggestions_task_id_fkey"
      columns: ["task_id"]
isOneToOne: false
      referencedRelation: "tasks"
      referencedColumns: ["id"]
    }
                  ]
                },"model_calls": {
                  Row: {
                    "cache_write_tokens": number | null,"cached_tokens": number | null,"case_id": string | null,"cost_usd": number | null,"created_at": string,"error_code": string | null,"evidence_refs": NonNullable<Json>,"feature": string,"field_key": string | null,"finished_at": string | null,"id": string,"input_tokens": number | null,"latency_ms": number | null,"model": string | null,"ok": boolean | null,"output_sha256": string | null,"output_tokens": number | null,"prompt_version": string | null,"provider": string | null,"redactions": number | null,"user_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "cache_write_tokens"?: number | null,"cached_tokens"?: number | null,"case_id"?: string | null,"cost_usd"?: number | null,"created_at"?: string,"error_code"?: string | null,"evidence_refs"?: NonNullable<Json>,"feature": string,"field_key"?: string | null,"finished_at"?: string | null,"id"?: string,"input_tokens"?: number | null,"latency_ms"?: number | null,"model"?: string | null,"ok"?: boolean | null,"output_sha256"?: string | null,"output_tokens"?: number | null,"prompt_version"?: string | null,"provider"?: string | null,"redactions"?: number | null,"user_id"?: string | null
                  }
                  Update: {
                    "cache_write_tokens"?: number | null,"cached_tokens"?: number | null,"case_id"?: string | null,"cost_usd"?: number | null,"created_at"?: string,"error_code"?: string | null,"evidence_refs"?: NonNullable<Json>,"feature"?: string,"field_key"?: string | null,"finished_at"?: string | null,"id"?: string,"input_tokens"?: number | null,"latency_ms"?: number | null,"model"?: string | null,"ok"?: boolean | null,"output_sha256"?: string | null,"output_tokens"?: number | null,"prompt_version"?: string | null,"provider"?: string | null,"redactions"?: number | null,"user_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "model_calls_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "cases"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "model_calls_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_dashboard"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "model_calls_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_money"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "model_calls_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_report_progress"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "model_calls_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "model_calls_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    }
                  ]
                },"name_match_verdicts": {
                  Row: {
                    "case_id": string,"created_at": string,"id": string,"model": string | null,"pair_hash": string,"reason": string | null,"verdict": string
                  }
                  ComputedFields: never
                  Insert: {
                    "case_id": string,"created_at"?: string,"id"?: string,"model"?: string | null,"pair_hash": string,"reason"?: string | null,"verdict": string
                  }
                  Update: {
                    "case_id"?: string,"created_at"?: string,"id"?: string,"model"?: string | null,"pair_hash"?: string,"reason"?: string | null,"verdict"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "name_match_verdicts_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "cases"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "name_match_verdicts_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_dashboard"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "name_match_verdicts_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_money"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "name_match_verdicts_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_report_progress"
      referencedColumns: ["case_id"]
    }
                  ]
                },"notifications": {
                  Row: {
                    "body": string | null,"case_id": string | null,"created_at": string,"dedupe_key": string | null,"id": number,"kind": string,"read_at": string | null,"title": string,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "body"?: string | null,"case_id"?: string | null,"created_at"?: string,"dedupe_key"?: string | null,"id"?: never,"kind": string,"read_at"?: string | null,"title": string,"user_id": string
                  }
                  Update: {
                    "body"?: string | null,"case_id"?: string | null,"created_at"?: string,"dedupe_key"?: string | null,"id"?: never,"kind"?: string,"read_at"?: string | null,"title"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "notifications_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "cases"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "notifications_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_dashboard"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "notifications_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_money"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "notifications_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_report_progress"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "notifications_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "notifications_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    }
                  ]
                },"parties": {
                  Row: {
                    "address": string | null,"age": number | null,"case_id": string,"created_at": string,"id": string,"name": string,"notes": string | null,"phone": string | null,"role": Database["public"]['Enums']["party_role"]
                  }
                  ComputedFields: never
                  Insert: {
                    "address"?: string | null,"age"?: number | null,"case_id": string,"created_at"?: string,"id"?: string,"name": string,"notes"?: string | null,"phone"?: string | null,"role": Database["public"]['Enums']["party_role"]
                  }
                  Update: {
                    "address"?: string | null,"age"?: number | null,"case_id"?: string,"created_at"?: string,"id"?: string,"name"?: string,"notes"?: string | null,"phone"?: string | null,"role"?: Database["public"]['Enums']["party_role"]
                  }
                  Relationships: [
                    {
      foreignKeyName: "parties_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "cases"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "parties_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_dashboard"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "parties_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_money"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "parties_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_report_progress"
      referencedColumns: ["case_id"]
    }
                  ]
                },"processing_jobs": {
                  Row: {
                    "attempts": number,"created_at": string,"evidence_id": string,"finished_at": string | null,"id": number,"last_error": string | null,"locked_at": string | null,"locked_by": string | null,"max_attempts": number,"pipeline_version": string,"run_after": string,"stage": Database["public"]['Enums']["processing_stage"],"started_at": string | null,"status": Database["public"]['Enums']["job_status"]
                  }
                  ComputedFields: never
                  Insert: {
                    "attempts"?: number,"created_at"?: string,"evidence_id": string,"finished_at"?: string | null,"id"?: never,"last_error"?: string | null,"locked_at"?: string | null,"locked_by"?: string | null,"max_attempts"?: number,"pipeline_version"?: string,"run_after"?: string,"stage": Database["public"]['Enums']["processing_stage"],"started_at"?: string | null,"status"?: Database["public"]['Enums']["job_status"]
                  }
                  Update: {
                    "attempts"?: number,"created_at"?: string,"evidence_id"?: string,"finished_at"?: string | null,"id"?: never,"last_error"?: string | null,"locked_at"?: string | null,"locked_by"?: string | null,"max_attempts"?: number,"pipeline_version"?: string,"run_after"?: string,"stage"?: Database["public"]['Enums']["processing_stage"],"started_at"?: string | null,"status"?: Database["public"]['Enums']["job_status"]
                  }
                  Relationships: [
                    {
      foreignKeyName: "processing_jobs_evidence_id_fkey"
      columns: ["evidence_id"]
isOneToOne: false
      referencedRelation: "evidence"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "processing_jobs_evidence_id_fkey"
      columns: ["evidence_id"]
isOneToOne: false
      referencedRelation: "v_evidence_processing"
      referencedColumns: ["evidence_id"]
    },{
      foreignKeyName: "processing_jobs_evidence_id_fkey"
      columns: ["evidence_id"]
isOneToOne: false
      referencedRelation: "v_field_evidence_labels"
      referencedColumns: ["evidence_id"]
    }
                  ]
                },"profiles": {
                  Row: {
                    "availability": Database["public"]['Enums']["staff_availability"],"availability_until": string | null,"created_at": string,"deactivated_at": string | null,"full_name": string,"id": string,"is_active": boolean,"max_open_cases": number | null,"phone": string | null,"region": string | null,"role": Database["public"]['Enums']["user_role"],"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "availability"?: Database["public"]['Enums']["staff_availability"],"availability_until"?: string | null,"created_at"?: string,"deactivated_at"?: string | null,"full_name": string,"id": string,"is_active"?: boolean,"max_open_cases"?: number | null,"phone"?: string | null,"region"?: string | null,"role": Database["public"]['Enums']["user_role"],"updated_at"?: string
                  }
                  Update: {
                    "availability"?: Database["public"]['Enums']["staff_availability"],"availability_until"?: string | null,"created_at"?: string,"deactivated_at"?: string | null,"full_name"?: string,"id"?: string,"is_active"?: boolean,"max_open_cases"?: number | null,"phone"?: string | null,"region"?: string | null,"role"?: Database["public"]['Enums']["user_role"],"updated_at"?: string
                  }
                  Relationships: [
                    
                  ]
                },"recording_crops": {
                  Row: {
                    "actor_id": string,"case_id": string,"client_crop_id": string,"created_at": string,"crops": NonNullable<Json>,"id": string,"kept_ms": number,"recording_id": string,"seq": number,"task_id": string,"total_ms": number
                  }
                  ComputedFields: never
                  Insert: {
                    "actor_id": string,"case_id": string,"client_crop_id": string,"created_at"?: string,"crops": NonNullable<Json>,"id"?: string,"kept_ms": number,"recording_id": string,"seq"?: never,"task_id": string,"total_ms": number
                  }
                  Update: {
                    "actor_id"?: string,"case_id"?: string,"client_crop_id"?: string,"created_at"?: string,"crops"?: NonNullable<Json>,"id"?: string,"kept_ms"?: number,"recording_id"?: string,"seq"?: never,"task_id"?: string,"total_ms"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "recording_crops_actor_id_fkey"
      columns: ["actor_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "recording_crops_actor_id_fkey"
      columns: ["actor_id"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "recording_crops_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "cases"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "recording_crops_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_dashboard"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "recording_crops_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_money"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "recording_crops_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_report_progress"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "recording_crops_task_id_fkey"
      columns: ["task_id"]
isOneToOne: false
      referencedRelation: "tasks"
      referencedColumns: ["id"]
    }
                  ]
                },"recording_cut_jobs": {
                  Row: {
                    "attempts": number,"case_id": string,"created_at": string,"crop_id": string,"due_at": string,"erased_at": string | null,"finished_at": string | null,"id": string,"last_error": string | null,"locked_at": string | null,"locked_by": string | null,"max_attempts": number,"operator_id": string,"recording_id": string,"run_after": string,"started_at": string | null,"status": string,"task_id": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "attempts"?: number,"case_id": string,"created_at"?: string,"crop_id": string,"due_at": string,"erased_at"?: string | null,"finished_at"?: string | null,"id"?: string,"last_error"?: string | null,"locked_at"?: string | null,"locked_by"?: string | null,"max_attempts"?: number,"operator_id": string,"recording_id": string,"run_after"?: string,"started_at"?: string | null,"status"?: string,"task_id": string,"updated_at"?: string
                  }
                  Update: {
                    "attempts"?: number,"case_id"?: string,"created_at"?: string,"crop_id"?: string,"due_at"?: string,"erased_at"?: string | null,"finished_at"?: string | null,"id"?: string,"last_error"?: string | null,"locked_at"?: string | null,"locked_by"?: string | null,"max_attempts"?: number,"operator_id"?: string,"recording_id"?: string,"run_after"?: string,"started_at"?: string | null,"status"?: string,"task_id"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "recording_cut_jobs_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "cases"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "recording_cut_jobs_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_dashboard"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "recording_cut_jobs_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_money"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "recording_cut_jobs_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_report_progress"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "recording_cut_jobs_crop_id_fkey"
      columns: ["crop_id"]
isOneToOne: false
      referencedRelation: "recording_crops"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "recording_cut_jobs_operator_id_fkey"
      columns: ["operator_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "recording_cut_jobs_operator_id_fkey"
      columns: ["operator_id"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "recording_cut_jobs_task_id_fkey"
      columns: ["task_id"]
isOneToOne: false
      referencedRelation: "tasks"
      referencedColumns: ["id"]
    }
                  ]
                },"report_annexures": {
                  Row: {
                    "caption": string | null,"evidence_id": string,"position": number,"report_id": string,"section_key": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "caption"?: string | null,"evidence_id": string,"position": number,"report_id": string,"section_key"?: string | null
                  }
                  Update: {
                    "caption"?: string | null,"evidence_id"?: string,"position"?: number,"report_id"?: string,"section_key"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "report_annexures_evidence_id_fkey"
      columns: ["evidence_id"]
isOneToOne: false
      referencedRelation: "evidence"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "report_annexures_evidence_id_fkey"
      columns: ["evidence_id"]
isOneToOne: false
      referencedRelation: "v_evidence_processing"
      referencedColumns: ["evidence_id"]
    },{
      foreignKeyName: "report_annexures_evidence_id_fkey"
      columns: ["evidence_id"]
isOneToOne: false
      referencedRelation: "v_field_evidence_labels"
      referencedColumns: ["evidence_id"]
    },{
      foreignKeyName: "report_annexures_report_id_fkey"
      columns: ["report_id"]
isOneToOne: false
      referencedRelation: "reports"
      referencedColumns: ["id"]
    }
                  ]
                },"report_approvals": {
                  Row: {
                    "case_id": string,"comments": string | null,"decided_at": string | null,"decided_by": string | null,"decision": Database["public"]['Enums']["approval_decision"],"id": string,"report_id": string,"requested_at": string,"requested_by": string
                  }
                  ComputedFields: never
                  Insert: {
                    "case_id": string,"comments"?: string | null,"decided_at"?: string | null,"decided_by"?: string | null,"decision"?: Database["public"]['Enums']["approval_decision"],"id"?: string,"report_id": string,"requested_at"?: string,"requested_by"?: string
                  }
                  Update: {
                    "case_id"?: string,"comments"?: string | null,"decided_at"?: string | null,"decided_by"?: string | null,"decision"?: Database["public"]['Enums']["approval_decision"],"id"?: string,"report_id"?: string,"requested_at"?: string,"requested_by"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "report_approvals_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "cases"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "report_approvals_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_dashboard"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "report_approvals_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_money"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "report_approvals_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_report_progress"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "report_approvals_decided_by_fkey"
      columns: ["decided_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "report_approvals_decided_by_fkey"
      columns: ["decided_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "report_approvals_report_id_fkey"
      columns: ["report_id"]
isOneToOne: true
      referencedRelation: "reports"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "report_approvals_requested_by_fkey"
      columns: ["requested_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "report_approvals_requested_by_fkey"
      columns: ["requested_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    }
                  ]
                },"report_drafts": {
                  Row: {
                    "base_values_token": string | null,"bundle_sha256": string | null,"case_id": string,"context": Json | null,"created_at": string,"error_code": string | null,"finished_at": string | null,"id": string,"judgement_id": string,"model": string | null,"model_call_id": string,"output": Json | null,"output_hashes": Json | null,"output_purged_at": string | null,"prompt_version": string | null,"provider": string | null,"requested_by": string,"started_at": string | null,"status": string,"template_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "base_values_token"?: string | null,"bundle_sha256"?: string | null,"case_id": string,"context"?: Json | null,"created_at"?: string,"error_code"?: string | null,"finished_at"?: string | null,"id"?: string,"judgement_id": string,"model"?: string | null,"model_call_id": string,"output"?: Json | null,"output_hashes"?: Json | null,"output_purged_at"?: string | null,"prompt_version"?: string | null,"provider"?: string | null,"requested_by": string,"started_at"?: string | null,"status"?: string,"template_id": string
                  }
                  Update: {
                    "base_values_token"?: string | null,"bundle_sha256"?: string | null,"case_id"?: string,"context"?: Json | null,"created_at"?: string,"error_code"?: string | null,"finished_at"?: string | null,"id"?: string,"judgement_id"?: string,"model"?: string | null,"model_call_id"?: string,"output"?: Json | null,"output_hashes"?: Json | null,"output_purged_at"?: string | null,"prompt_version"?: string | null,"provider"?: string | null,"requested_by"?: string,"started_at"?: string | null,"status"?: string,"template_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "report_drafts_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "cases"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "report_drafts_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_dashboard"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "report_drafts_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_money"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "report_drafts_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_report_progress"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "report_drafts_judgement_id_fkey"
      columns: ["judgement_id"]
isOneToOne: false
      referencedRelation: "case_judgements"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "report_drafts_model_call_id_fkey"
      columns: ["model_call_id"]
isOneToOne: true
      referencedRelation: "model_calls"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "report_drafts_requested_by_fkey"
      columns: ["requested_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "report_drafts_requested_by_fkey"
      columns: ["requested_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "report_drafts_template_id_fkey"
      columns: ["template_id"]
isOneToOne: false
      referencedRelation: "case_templates"
      referencedColumns: ["id"]
    }
                  ]
                },"report_files": {
                  Row: {
                    "created_at": string,"format": string,"report_id": string,"sha256": string | null,"size_bytes": number | null,"storage_path": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"format": string,"report_id": string,"sha256"?: string | null,"size_bytes"?: number | null,"storage_path": string
                  }
                  Update: {
                    "created_at"?: string,"format"?: string,"report_id"?: string,"sha256"?: string | null,"size_bytes"?: number | null,"storage_path"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "report_files_report_id_fkey"
      columns: ["report_id"]
isOneToOne: false
      referencedRelation: "reports"
      referencedColumns: ["id"]
    }
                  ]
                },"report_photo_choices": {
                  Row: {
                    "caption": string | null,"case_id": string,"chosen_at": string,"chosen_by": string,"draft_id": string | null,"evidence_id": string,"id": string,"position": number,"section_key": string
                  }
                  ComputedFields: never
                  Insert: {
                    "caption"?: string | null,"case_id": string,"chosen_at"?: string,"chosen_by": string,"draft_id"?: string | null,"evidence_id": string,"id"?: string,"position": number,"section_key": string
                  }
                  Update: {
                    "caption"?: string | null,"case_id"?: string,"chosen_at"?: string,"chosen_by"?: string,"draft_id"?: string | null,"evidence_id"?: string,"id"?: string,"position"?: number,"section_key"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "report_photo_choices_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "cases"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "report_photo_choices_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_dashboard"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "report_photo_choices_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_money"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "report_photo_choices_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_report_progress"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "report_photo_choices_chosen_by_fkey"
      columns: ["chosen_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "report_photo_choices_chosen_by_fkey"
      columns: ["chosen_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "report_photo_choices_draft_id_fkey"
      columns: ["draft_id"]
isOneToOne: false
      referencedRelation: "report_drafts"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "report_photo_choices_evidence_id_fkey"
      columns: ["evidence_id"]
isOneToOne: false
      referencedRelation: "evidence"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "report_photo_choices_evidence_id_fkey"
      columns: ["evidence_id"]
isOneToOne: false
      referencedRelation: "v_evidence_processing"
      referencedColumns: ["evidence_id"]
    },{
      foreignKeyName: "report_photo_choices_evidence_id_fkey"
      columns: ["evidence_id"]
isOneToOne: false
      referencedRelation: "v_field_evidence_labels"
      referencedColumns: ["evidence_id"]
    }
                  ]
                },"report_sends": {
                  Row: {
                    "attachment_name": string,"attempts": number,"body": string,"case_id": string,"cc_addresses": (string)[],"claimed_at": string | null,"delivery": string | null,"error": string | null,"formats": (string)[],"gmail_thread_id": string | null,"id": string,"in_reply_to": string | null,"link_expires_at": string | null,"message_id": string | null,"pack_path": string | null,"references_ids": (string)[],"report_id": string,"requested_at": string,"requested_by": string,"sent_at": string | null,"source_email_id": string | null,"status": string,"subject": string,"submission_id": string | null,"test_recipient": string | null,"to_addresses": (string)[]
                  }
                  ComputedFields: never
                  Insert: {
                    "attachment_name": string,"attempts"?: number,"body": string,"case_id": string,"cc_addresses"?: (string)[],"claimed_at"?: string | null,"delivery"?: string | null,"error"?: string | null,"formats": (string)[],"gmail_thread_id"?: string | null,"id"?: string,"in_reply_to"?: string | null,"link_expires_at"?: string | null,"message_id"?: string | null,"pack_path"?: string | null,"references_ids"?: (string)[],"report_id": string,"requested_at"?: string,"requested_by"?: string,"sent_at"?: string | null,"source_email_id"?: string | null,"status"?: string,"subject": string,"submission_id"?: string | null,"test_recipient"?: string | null,"to_addresses": (string)[]
                  }
                  Update: {
                    "attachment_name"?: string,"attempts"?: number,"body"?: string,"case_id"?: string,"cc_addresses"?: (string)[],"claimed_at"?: string | null,"delivery"?: string | null,"error"?: string | null,"formats"?: (string)[],"gmail_thread_id"?: string | null,"id"?: string,"in_reply_to"?: string | null,"link_expires_at"?: string | null,"message_id"?: string | null,"pack_path"?: string | null,"references_ids"?: (string)[],"report_id"?: string,"requested_at"?: string,"requested_by"?: string,"sent_at"?: string | null,"source_email_id"?: string | null,"status"?: string,"subject"?: string,"submission_id"?: string | null,"test_recipient"?: string | null,"to_addresses"?: (string)[]
                  }
                  Relationships: [
                    {
      foreignKeyName: "report_sends_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "cases"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "report_sends_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_dashboard"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "report_sends_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_money"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "report_sends_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_report_progress"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "report_sends_report_id_fkey"
      columns: ["report_id"]
isOneToOne: false
      referencedRelation: "reports"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "report_sends_requested_by_fkey"
      columns: ["requested_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "report_sends_requested_by_fkey"
      columns: ["requested_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "report_sends_source_email_id_fkey"
      columns: ["source_email_id"]
isOneToOne: false
      referencedRelation: "emails"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "report_sends_submission_id_fkey"
      columns: ["submission_id"]
isOneToOne: false
      referencedRelation: "submissions"
      referencedColumns: ["id"]
    }
                  ]
                },"reports": {
                  Row: {
                    "case_id": string,"created_at": string,"field_values": Json | null,"id": string,"notes": string | null,"origin": string,"status": Database["public"]['Enums']["report_status"],"storage_path": string,"template_id": string | null,"template_version": number | null,"uploaded_by": string,"values_token": string | null,"version": number
                  }
                  ComputedFields: never
                  Insert: {
                    "case_id": string,"created_at"?: string,"field_values"?: Json | null,"id"?: string,"notes"?: string | null,"origin"?: string,"status"?: Database["public"]['Enums']["report_status"],"storage_path": string,"template_id"?: string | null,"template_version"?: number | null,"uploaded_by": string,"values_token"?: string | null,"version": number
                  }
                  Update: {
                    "case_id"?: string,"created_at"?: string,"field_values"?: Json | null,"id"?: string,"notes"?: string | null,"origin"?: string,"status"?: Database["public"]['Enums']["report_status"],"storage_path"?: string,"template_id"?: string | null,"template_version"?: number | null,"uploaded_by"?: string,"values_token"?: string | null,"version"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "reports_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "cases"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "reports_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_dashboard"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "reports_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_money"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "reports_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_report_progress"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "reports_template_id_fkey"
      columns: ["template_id"]
isOneToOne: false
      referencedRelation: "case_templates"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "reports_uploaded_by_fkey"
      columns: ["uploaded_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "reports_uploaded_by_fkey"
      columns: ["uploaded_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    }
                  ]
                },"sos_alerts": {
                  Row: {
                    "ack_note": string | null,"acknowledged_at": string | null,"acknowledged_by": string | null,"battery_pct": number | null,"client_sos_id": string,"device_id": string | null,"dispatch_count": number,"id": string,"last_dispatch_at": string | null,"profile_id": string,"raised_at": string,"received_at": string,"sms_short_id": string | null,"source": string
                  }
                  ComputedFields: never
                  Insert: {
                    "ack_note"?: string | null,"acknowledged_at"?: string | null,"acknowledged_by"?: string | null,"battery_pct"?: number | null,"client_sos_id": string,"device_id"?: string | null,"dispatch_count"?: number,"id"?: string,"last_dispatch_at"?: string | null,"profile_id": string,"raised_at": string,"received_at"?: string,"sms_short_id"?: string | null,"source": string
                  }
                  Update: {
                    "ack_note"?: string | null,"acknowledged_at"?: string | null,"acknowledged_by"?: string | null,"battery_pct"?: number | null,"client_sos_id"?: string,"device_id"?: string | null,"dispatch_count"?: number,"id"?: string,"last_dispatch_at"?: string | null,"profile_id"?: string,"raised_at"?: string,"received_at"?: string,"sms_short_id"?: string | null,"source"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "sos_alerts_acknowledged_by_fkey"
      columns: ["acknowledged_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "sos_alerts_acknowledged_by_fkey"
      columns: ["acknowledged_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "sos_alerts_profile_id_fkey"
      columns: ["profile_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "sos_alerts_profile_id_fkey"
      columns: ["profile_id"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    }
                  ]
                },"sos_locations": {
                  Row: {
                    "accuracy_m": number | null,"battery_pct": number | null,"client_point_id": string,"id": number,"lat": number,"lon": number,"mocked": boolean | null,"received_at": string,"recorded_at": string,"sos_id": string,"source": string
                  }
                  ComputedFields: never
                  Insert: {
                    "accuracy_m"?: number | null,"battery_pct"?: number | null,"client_point_id": string,"id"?: never,"lat": number,"lon": number,"mocked"?: boolean | null,"received_at"?: string,"recorded_at": string,"sos_id": string,"source": string
                  }
                  Update: {
                    "accuracy_m"?: number | null,"battery_pct"?: number | null,"client_point_id"?: string,"id"?: never,"lat"?: number,"lon"?: number,"mocked"?: boolean | null,"received_at"?: string,"recorded_at"?: string,"sos_id"?: string,"source"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "sos_locations_sos_id_fkey"
      columns: ["sos_id"]
isOneToOne: false
      referencedRelation: "sos_alerts"
      referencedColumns: ["id"]
    }
                  ]
                },"sos_sms_messages": {
                  Row: {
                    "body": string,"from_e164": string | null,"from_raw": string,"id": number,"outcome": string,"profile_id": string | null,"provider": string,"provider_message_id": string,"provider_received_at": string | null,"received_at": string,"sos_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "body": string,"from_e164"?: string | null,"from_raw": string,"id"?: never,"outcome": string,"profile_id"?: string | null,"provider": string,"provider_message_id": string,"provider_received_at"?: string | null,"received_at"?: string,"sos_id"?: string | null
                  }
                  Update: {
                    "body"?: string,"from_e164"?: string | null,"from_raw"?: string,"id"?: never,"outcome"?: string,"profile_id"?: string | null,"provider"?: string,"provider_message_id"?: string,"provider_received_at"?: string | null,"received_at"?: string,"sos_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "sos_sms_messages_profile_id_fkey"
      columns: ["profile_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "sos_sms_messages_profile_id_fkey"
      columns: ["profile_id"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "sos_sms_messages_sos_id_fkey"
      columns: ["sos_id"]
isOneToOne: false
      referencedRelation: "sos_alerts"
      referencedColumns: ["id"]
    }
                  ]
                },"sos_sms_numbers": {
                  Row: {
                    "e164": string,"label": string | null,"slot": number,"updated_at": string,"updated_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "e164": string,"label"?: string | null,"slot": number,"updated_at"?: string,"updated_by"?: string | null
                  }
                  Update: {
                    "e164"?: string,"label"?: string | null,"slot"?: number,"updated_at"?: string,"updated_by"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "sos_sms_numbers_updated_by_fkey"
      columns: ["updated_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "sos_sms_numbers_updated_by_fkey"
      columns: ["updated_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    }
                  ]
                },"submissions": {
                  Row: {
                    "ack_note": string | null,"acknowledged_at": string | null,"acknowledged_by": string | null,"case_id": string,"cc_addresses": (string)[],"channel": Database["public"]['Enums']["submission_channel"],"formats": (string)[],"gmail_thread_id": string | null,"id": string,"insurer_reference": string | null,"notes": string | null,"reopen_reason": string | null,"reopened_at": string | null,"reopened_by": string | null,"report_id": string,"sent_message_id": string | null,"submitted_at": string,"submitted_by": string,"to_addresses": (string)[]
                  }
                  ComputedFields: never
                  Insert: {
                    "ack_note"?: string | null,"acknowledged_at"?: string | null,"acknowledged_by"?: string | null,"case_id": string,"cc_addresses"?: (string)[],"channel": Database["public"]['Enums']["submission_channel"],"formats"?: (string)[],"gmail_thread_id"?: string | null,"id"?: string,"insurer_reference"?: string | null,"notes"?: string | null,"reopen_reason"?: string | null,"reopened_at"?: string | null,"reopened_by"?: string | null,"report_id": string,"sent_message_id"?: string | null,"submitted_at"?: string,"submitted_by": string,"to_addresses"?: (string)[]
                  }
                  Update: {
                    "ack_note"?: string | null,"acknowledged_at"?: string | null,"acknowledged_by"?: string | null,"case_id"?: string,"cc_addresses"?: (string)[],"channel"?: Database["public"]['Enums']["submission_channel"],"formats"?: (string)[],"gmail_thread_id"?: string | null,"id"?: string,"insurer_reference"?: string | null,"notes"?: string | null,"reopen_reason"?: string | null,"reopened_at"?: string | null,"reopened_by"?: string | null,"report_id"?: string,"sent_message_id"?: string | null,"submitted_at"?: string,"submitted_by"?: string,"to_addresses"?: (string)[]
                  }
                  Relationships: [
                    {
      foreignKeyName: "submissions_acknowledged_by_fkey"
      columns: ["acknowledged_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "submissions_acknowledged_by_fkey"
      columns: ["acknowledged_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "submissions_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "cases"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "submissions_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_dashboard"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "submissions_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_money"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "submissions_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_report_progress"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "submissions_reopened_by_fkey"
      columns: ["reopened_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "submissions_reopened_by_fkey"
      columns: ["reopened_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "submissions_report_id_fkey"
      columns: ["report_id"]
isOneToOne: false
      referencedRelation: "reports"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "submissions_submitted_by_fkey"
      columns: ["submitted_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "submissions_submitted_by_fkey"
      columns: ["submitted_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    }
                  ]
                },"task_checklist_items": {
                  Row: {
                    "added_by": string | null,"camera_only": boolean,"category_id": string | null,"client_item_id": string | null,"completed_at": string | null,"description": string,"id": string,"is_mandatory": boolean,"note": string | null,"origin": string,"position": number,"required_evidence_type": Database["public"]['Enums']["evidence_type"],"source_template_item_id": string | null,"status": Database["public"]['Enums']["checklist_status"],"task_id": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "added_by"?: string | null,"camera_only"?: boolean,"category_id"?: string | null,"client_item_id"?: string | null,"completed_at"?: string | null,"description": string,"id"?: string,"is_mandatory"?: boolean,"note"?: string | null,"origin"?: string,"position": number,"required_evidence_type"?: Database["public"]['Enums']["evidence_type"],"source_template_item_id"?: string | null,"status"?: Database["public"]['Enums']["checklist_status"],"task_id": string,"updated_at"?: string
                  }
                  Update: {
                    "added_by"?: string | null,"camera_only"?: boolean,"category_id"?: string | null,"client_item_id"?: string | null,"completed_at"?: string | null,"description"?: string,"id"?: string,"is_mandatory"?: boolean,"note"?: string | null,"origin"?: string,"position"?: number,"required_evidence_type"?: Database["public"]['Enums']["evidence_type"],"source_template_item_id"?: string | null,"status"?: Database["public"]['Enums']["checklist_status"],"task_id"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "task_checklist_items_added_by_fkey"
      columns: ["added_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "task_checklist_items_added_by_fkey"
      columns: ["added_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "task_checklist_items_category_id_fkey"
      columns: ["category_id"]
isOneToOne: false
      referencedRelation: "evidence_categories"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "task_checklist_items_source_template_item_id_fkey"
      columns: ["source_template_item_id"]
isOneToOne: false
      referencedRelation: "checklist_template_items"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "task_checklist_items_task_id_fkey"
      columns: ["task_id"]
isOneToOne: false
      referencedRelation: "tasks"
      referencedColumns: ["id"]
    }
                  ]
                },"task_holds": {
                  Row: {
                    "held_from": string,"held_until": string | null,"id": number,"profile_id": string,"task_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "held_from"?: string,"held_until"?: string | null,"id"?: never,"profile_id": string,"task_id": string
                  }
                  Update: {
                    "held_from"?: string,"held_until"?: string | null,"id"?: never,"profile_id"?: string,"task_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "task_holds_profile_id_fkey"
      columns: ["profile_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "task_holds_profile_id_fkey"
      columns: ["profile_id"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "task_holds_task_id_fkey"
      columns: ["task_id"]
isOneToOne: false
      referencedRelation: "tasks"
      referencedColumns: ["id"]
    }
                  ]
                },"task_shared_files": {
                  Row: {
                    "case_id": string,"evidence_id": string,"id": string,"shared_at": string,"shared_by": string | null,"task_id": string,"unshared_at": string | null,"unshared_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "case_id": string,"evidence_id": string,"id"?: string,"shared_at"?: string,"shared_by"?: string | null,"task_id": string,"unshared_at"?: string | null,"unshared_by"?: string | null
                  }
                  Update: {
                    "case_id"?: string,"evidence_id"?: string,"id"?: string,"shared_at"?: string,"shared_by"?: string | null,"task_id"?: string,"unshared_at"?: string | null,"unshared_by"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "task_shared_files_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "cases"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "task_shared_files_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_dashboard"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "task_shared_files_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_money"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "task_shared_files_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_report_progress"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "task_shared_files_evidence_id_fkey"
      columns: ["evidence_id"]
isOneToOne: false
      referencedRelation: "evidence"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "task_shared_files_evidence_id_fkey"
      columns: ["evidence_id"]
isOneToOne: false
      referencedRelation: "v_evidence_processing"
      referencedColumns: ["evidence_id"]
    },{
      foreignKeyName: "task_shared_files_evidence_id_fkey"
      columns: ["evidence_id"]
isOneToOne: false
      referencedRelation: "v_field_evidence_labels"
      referencedColumns: ["evidence_id"]
    },{
      foreignKeyName: "task_shared_files_shared_by_fkey"
      columns: ["shared_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "task_shared_files_shared_by_fkey"
      columns: ["shared_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "task_shared_files_task_id_fkey"
      columns: ["task_id"]
isOneToOne: false
      referencedRelation: "tasks"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "task_shared_files_unshared_by_fkey"
      columns: ["unshared_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "task_shared_files_unshared_by_fkey"
      columns: ["unshared_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    }
                  ]
                },"tasks": {
                  Row: {
                    "assignee_id": string | null,"case_id": string,"completed_at": string | null,"created_at": string,"created_by": string | null,"due_at": string | null,"id": string,"instructions": string | null,"intention": string | null,"kind": Database["public"]['Enums']["task_kind"],"location_lat": number | null,"location_lng": number | null,"location_text": string | null,"parent_task_id": string | null,"reason": string | null,"started_at": string | null,"status": Database["public"]['Enums']["task_status"],"title": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "assignee_id"?: string | null,"case_id": string,"completed_at"?: string | null,"created_at"?: string,"created_by"?: string | null,"due_at"?: string | null,"id"?: string,"instructions"?: string | null,"intention"?: string | null,"kind"?: Database["public"]['Enums']["task_kind"],"location_lat"?: number | null,"location_lng"?: number | null,"location_text"?: string | null,"parent_task_id"?: string | null,"reason"?: string | null,"started_at"?: string | null,"status"?: Database["public"]['Enums']["task_status"],"title": string,"updated_at"?: string
                  }
                  Update: {
                    "assignee_id"?: string | null,"case_id"?: string,"completed_at"?: string | null,"created_at"?: string,"created_by"?: string | null,"due_at"?: string | null,"id"?: string,"instructions"?: string | null,"intention"?: string | null,"kind"?: Database["public"]['Enums']["task_kind"],"location_lat"?: number | null,"location_lng"?: number | null,"location_text"?: string | null,"parent_task_id"?: string | null,"reason"?: string | null,"started_at"?: string | null,"status"?: Database["public"]['Enums']["task_status"],"title"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "tasks_assignee_id_fkey"
      columns: ["assignee_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "tasks_assignee_id_fkey"
      columns: ["assignee_id"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "tasks_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "cases"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "tasks_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_dashboard"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "tasks_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_money"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "tasks_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_report_progress"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "tasks_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "tasks_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "tasks_parent_task_id_fkey"
      columns: ["parent_task_id"]
isOneToOne: false
      referencedRelation: "tasks"
      referencedColumns: ["id"]
    }
                  ]
                }
          }
          Views: {
            "v_case_checklist": {
                  Row: {
                    "added_by": string | null,"case_id": string,"category_id": string | null,"checklist_item_id": string,"description": string,"evidence_count": number | null,"is_mandatory": boolean,"origin": string,"position": number,"status": Database["public"]['Enums']["checklist_status"],"task_id": string
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "task_checklist_items_added_by_fkey"
      columns: ["added_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "task_checklist_items_added_by_fkey"
      columns: ["added_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "task_checklist_items_category_id_fkey"
      columns: ["category_id"]
isOneToOne: false
      referencedRelation: "evidence_categories"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "task_checklist_items_task_id_fkey"
      columns: ["task_id"]
isOneToOne: false
      referencedRelation: "tasks"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "tasks_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "cases"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "tasks_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_dashboard"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "tasks_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_money"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "tasks_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_report_progress"
      referencedColumns: ["case_id"]
    }
                  ]
                },"v_case_dashboard": {
                  Row: {
                    "active_assignees": string | null,"case_ref": string,"claim_type": Database["public"]['Enums']["claim_type"],"days_remaining": number | null,"due_at": string | null,"id": string,"insurer": string,"is_overdue": boolean | null,"open_tasks": number | null,"orchestrator": string | null,"received_at": string,"reinvestigation_rounds": number | null,"status": Database["public"]['Enums']["case_status"]
                  }
                  ComputedFields: never
                  Relationships: [
                    
                  ]
                },"v_case_money": {
                  Row: {
                    "age_days": number | null,"ageing_bucket": string | null,"ageing_from": string | null,"awaiting_count": number | null,"awaiting_fe": boolean | null,"bill_paise": number | null,"case_id": string,"case_ref": string,"disputed": boolean | null,"disputed_count": number | null,"fe_awaiting_paise": number | null,"fe_confirmed_paise": number | null,"fe_disputed_paise": number | null,"fe_fee_paise": number | null,"fe_outstanding_paise": number | null,"fe_paid_paise": number | null,"fe_without_fee": boolean | null,"insured_name": string | null,"insurer_id": string,"insurer_name": string,"insurer_outstanding_paise": number | null,"invoice_date": string | null,"invoice_no": string | null,"no_bill": boolean | null,"office_owner_id": string | null,"received_at": string,"received_paise": number | null,"received_without_bill": boolean | null,"status": Database["public"]['Enums']["case_status"],"submitted_at": string | null
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "cases_insurer_id_fkey"
      columns: ["insurer_id"]
isOneToOne: false
      referencedRelation: "insurers"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "cases_insurer_id_fkey"
      columns: ["insurer_id"]
isOneToOne: false
      referencedRelation: "v_insurer_money"
      referencedColumns: ["insurer_id"]
    },{
      foreignKeyName: "cases_office_owner_id_fkey"
      columns: ["office_owner_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "cases_office_owner_id_fkey"
      columns: ["office_owner_id"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    }
                  ]
                },"v_evidence_processing": {
                  Row: {
                    "case_id": string,"evidence_id": string,"state": string | null
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "evidence_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "cases"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "evidence_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_dashboard"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "evidence_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_money"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "evidence_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_report_progress"
      referencedColumns: ["case_id"]
    }
                  ]
                },"v_fe_money": {
                  Row: {
                    "awaiting_count": number | null,"awaiting_paise": number | null,"cases_with_fee": number | null,"confirmed_paise": number | null,"disputed_count": number | null,"disputed_paise": number | null,"fe_user_id": string,"fee_paise": number | null,"full_name": string,"is_active": boolean,"last_paid_on": string | null,"outstanding_paise": number | null,"paid_paise": number | null,"phone": string | null,"region": string | null
                  }
                  ComputedFields: never
                  Relationships: [
                    
                  ]
                },"v_fe_onboarding_status": {
                  Row: {
                    "agreement_signed": boolean | null,"current_agreement_id": string | null,"full_name": string | null,"status": string | null,"updated_at": string | null,"user_id": string | null
                  }
                  ComputedFields: never
                  Relationships: [
                    
                  ]
                },"v_field_evidence_labels": {
                  Row: {
                    "case_id": string,"category_code": string | null,"category_id": string | null,"category_name": string | null,"created_at": string | null,"description": string | null,"details": Json | null,"evidence_id": string,"intention_answered": string | null,"intention_note": string | null,"label_id": string | null,"source": Database["public"]['Enums']["label_source"] | null,"transcript": string | null,"transcript_en": string | null
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "evidence_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "cases"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "evidence_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_dashboard"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "evidence_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_case_money"
      referencedColumns: ["case_id"]
    },{
      foreignKeyName: "evidence_case_id_fkey"
      columns: ["case_id"]
isOneToOne: false
      referencedRelation: "v_report_progress"
      referencedColumns: ["case_id"]
    }
                  ]
                },"v_field_payments": {
                  Row: {
                    "amount_paise": number | null,"case_id": string | null,"case_paid_paise": number | null,"case_ref": string | null,"created_at": string | null,"fee_paise": number | null,"has_proof": boolean | null,"insured_name": string | null,"method": Database["public"]['Enums']["fe_payment_method"] | null,"note": string | null,"paid_on": string | null,"payment_id": string | null,"proof_path": string | null,"status": Database["public"]['Enums']["fe_payment_status"] | null,"transaction_ref": string | null
                  }
                  ComputedFields: never
                  Relationships: [
                    
                  ]
                },"v_insurer_money": {
                  Row: {
                    "billed_paise": number | null,"cases_billed": number | null,"cases_outstanding": number | null,"credited_paise": number | null,"insurer_id": string,"insurer_name": string,"last_received_on": string | null,"no_bill_cases": number | null,"oldest_unpaid_days": number | null,"oldest_unpaid_from": string | null,"outstanding_0_30_paise": number | null,"outstanding_31_60_paise": number | null,"outstanding_61_90_paise": number | null,"outstanding_90_plus_paise": number | null,"outstanding_paise": number | null,"received_paise": number | null,"tds_paise": number | null,"unallocated_paise": number | null,"unallocated_receipts": number | null
                  }
                  ComputedFields: never
                  Relationships: [
                    
                  ]
                },"v_insurer_receipts": {
                  Row: {
                    "allocated_paise": number | null,"amount_paise": number,"case_count": number | null,"created_at": string,"created_by": string,"gross_paise": number | null,"id": string,"insurer_id": string,"insurer_name": string,"method": Database["public"]['Enums']["fe_payment_method"],"note": string | null,"proof_path": string | null,"received_on": string,"tds_paise": number,"transaction_ref": string | null,"unallocated_paise": number | null,"void_reason": string | null,"voided": boolean | null,"voided_at": string | null,"voided_by": string | null
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "insurer_receipts_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "insurer_receipts_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    },{
      foreignKeyName: "insurer_receipts_insurer_id_fkey"
      columns: ["insurer_id"]
isOneToOne: false
      referencedRelation: "insurers"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "insurer_receipts_insurer_id_fkey"
      columns: ["insurer_id"]
isOneToOne: false
      referencedRelation: "v_insurer_money"
      referencedColumns: ["insurer_id"]
    },{
      foreignKeyName: "insurer_receipts_voided_by_fkey"
      columns: ["voided_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "insurer_receipts_voided_by_fkey"
      columns: ["voided_by"]
isOneToOne: false
      referencedRelation: "v_fe_money"
      referencedColumns: ["fe_user_id"]
    }
                  ]
                },"v_report_progress": {
                  Row: {
                    "case_id": string,"entered": number | null,"fields_filled": number | null,"fields_total": number | null,"from_email": number | null,"from_suggestions": number | null,"last_updated_at": string | null,"last_updated_by": string | null,"position": number,"required_filled": number | null,"required_total": number | null,"section_id": string,"section_key": string,"title": string
                  }
                  ComputedFields: never
                  Relationships: [
                    
                  ]
                }
          }
          Functions: {
            "acknowledge_crosscheck":
{ Args: { "p_case_id": string,"p_fingerprint": string,"p_note": string }; Returns: string
                           },
"acknowledge_sos":
{ Args: { "p_note"?: string,"p_sos_id": string }; Returns: Json
                           },
"activate_checklist_template":
{ Args: { "p_id": string }; Returns: undefined
                           },
"active_sos":
{ Args: Record<PropertyKey, never>; Returns: {
              "ack_note": string,"acknowledged_at": string,"acknowledged_by": string,"acknowledged_by_name": string,"battery_pct": number,"dispatch_count": number,"fe_name": string,"fe_phone": string,"locations": Json,"profile_id": string,"raised_at": string,"received_at": string,"sos_id": string,"source": string
            }[]
                           },
"add_evidence_comment":
{ Args: { "p_body": string,"p_client_comment_id": string,"p_evidence_id": string }; Returns: string
                           },
"add_field_checklist_item":
{ Args: { "p_client_item_id": string,"p_description": string,"p_task_id": string }; Returns: string
                           },
"add_mail_suggestion_to_task":
{ Args: { "p_category_id"?: string,"p_description"?: string,"p_is_mandatory"?: boolean,"p_suggestion_id": string,"p_task_id": string }; Returns: string
                           },
"add_sos_locations":
{ Args: { "p_locations"?: Json,"p_sos_id": string }; Returns: Json
                           },
"add_sos_locations_for_device":
{ Args: { "p_device_id": string,"p_locations"?: Json,"p_profile_id": string,"p_sos_id": string }; Returns: Json
                           },
"add_task_checklist_item":
{ Args: { "p_category_id"?: string,"p_description": string,"p_is_mandatory"?: boolean,"p_source_item_id"?: string,"p_task_id": string }; Returns: string
                           },
"admin_list_users":
{ Args: { "p_user_id"?: string }; Returns: {
              "banned_until": string,"created_at": string,"email": string,"full_name": string,"id": string,"is_active": boolean,"last_sign_in_at": string,"phone": string,"profile_phone": string,"region": string,"role": Database["public"]['Enums']["user_role"],"updated_at": string
            }[]
                           },
"alert_device_sms":
{ Args: { "p_battery": number,"p_body": string,"p_device_id": string,"p_from": string,"p_is_sos": boolean,"p_location": Json,"p_provider_message_id": string,"p_received_at": string,"p_secret": string,"p_short_id": string }; Returns: Json
                           },
"alert_device_state":
{ Args: { "p_device_id": string,"p_secret": string }; Returns: Json
                           },
"alert_device_token":
{ Args: { "p_device_id": string,"p_fcm_token": string,"p_secret": string }; Returns: Json
                           },
"allocate_insurer_receipt":
{ Args: { "p_allocations": Json,"p_receipt_id": string }; Returns: number
                           },
"apply_checklist_template":
{ Args: { "p_task_id": string,"p_template_id": string }; Returns: number
                           },
"approve_own_report":
{ Args: { "p_comment"?: string,"p_report_id": string }; Returns: string
                           },
"backfill_category_field_matches":
{ Args: { "p_limit"?: number }; Returns: number
                           },
"backfill_filename_labels":
{ Args: { "p_limit"?: number }; Returns: number
                           },
"can_upload_case_file":
{ Args: { "p_case_id": string }; Returns: boolean
                           },
"can_upload_evidence":
{ Args: { "p_task_id": string }; Returns: boolean
                           },
"can_upload_evidence_at":
{ Args: { "p_device_captured_at": string,"p_task_id": string }; Returns: boolean
                           },
"cancel_field_task":
{ Args: { "p_reason": string,"p_task_id": string }; Returns: undefined
                           },
"case_field_history":
{ Args: { "p_case_id": string }; Returns: {
              "action": string,"actor_id": string,"actor_name": string,"changed_at": string,"field_key": string,"new_value": string,"old_value": string,"source": string
            }[]
                           },
"case_location_flags":
{ Args: { "p_case_id": string }; Returns: {
              "far_count": number,"far_evidence_ids": (string)[],"mocked_count": number,"mocked_evidence_ids": (string)[]
            }[]
                           },
"case_outbox_status":
{ Args: { "p_case_id": string }; Returns: {
              "device_id": string,"full_name": string,"is_active": boolean,"oldest_pending_at": string,"pending_bytes": number,"pending_count": number,"profile_id": string,"reported_at": string
            }[]
                           },
"case_thread_state":
{ Args: { "p_case_id": string }; Returns: {
              "field_last_read_at": string,"staff_last_read_at": string
            }[]
                           },
"case_unreviewed_ai_fields":
{ Args: { "p_case_id": string }; Returns: {
              "draft_id": string,"field_key": string,"section_key": string
            }[]
                           },
"claim_compiled_pdf_jobs":
{ Args: { "p_lease_minutes"?: number,"p_limit": number,"p_worker": string }; Returns: {
              "attempts": number,
"case_id": string,
"checklist_item_id": string | null,
"client_request_id": string,
"created_at": string,
"evidence_id": string | null,
"finished_at": string | null,
"id": string,
"last_error": string | null,
"locked_at": string | null,
"locked_by": string | null,
"max_attempts": number,
"message_id": string | null,
"page_count": number | null,
"requested_by": string,
"run_after": string,
"skipped": NonNullable<Json>,
"source_ids": (string)[],
"started_at": string | null,
"status": Database["public"]['Enums']["job_status"],
"task_id": string,
"title": string
            }[]
                          SetofOptions: {
        from: "*"
        to: "compiled_pdf_jobs"
        isOneToOne: false
        isSetofReturn: true
      } },
"claim_email_analysis_jobs":
{ Args: { "p_lease_minutes"?: number,"p_limit": number,"p_worker": string }; Returns: {
              "attempts": number,
"calls": number,
"case_id": string,
"created_at": string,
"email_id": string,
"files_labelled": (string)[],
"files_sent": (string)[],
"files_skipped": NonNullable<Json>,
"finished_at": string | null,
"id": number,
"last_error": string | null,
"locked_at": string | null,
"locked_by": string | null,
"max_attempts": number,
"model": string | null,
"prompt_version": string | null,
"run_after": string,
"started_at": string | null,
"status": Database["public"]['Enums']["job_status"],
"suggestions": number
            }[]
                          SetofOptions: {
        from: "*"
        to: "email_analysis_jobs"
        isOneToOne: false
        isSetofReturn: true
      } },
"claim_fe_signed_copy_jobs":
{ Args: { "p_lease_minutes"?: number,"p_limit": number,"p_worker": string }; Returns: {
              "attempts": number,
"copy_id": string,
"created_at": string,
"error": string | null,
"finished_at": string | null,
"id": string,
"lease_until": string | null,
"max_attempts": number,
"run_after": string,
"started_at": string | null,
"status": string,
"user_id": string,
"worker": string | null
            }[]
                          SetofOptions: {
        from: "*"
        to: "fe_signed_copy_jobs"
        isOneToOne: false
        isSetofReturn: true
      } },
"claim_intake_retries":
{ Args: { "p_limit"?: number }; Returns: {
              "id": string,"raw_storage_path": string
            }[]
                           },
"claim_processing_jobs":
{ Args: { "p_limit": number,"p_stages": (Database["public"]['Enums']["processing_stage"])[],"p_worker": string }; Returns: {
              "attempts": number,
"created_at": string,
"evidence_id": string,
"finished_at": string | null,
"id": number,
"last_error": string | null,
"locked_at": string | null,
"locked_by": string | null,
"max_attempts": number,
"pipeline_version": string,
"run_after": string,
"stage": Database["public"]['Enums']["processing_stage"],
"started_at": string | null,
"status": Database["public"]['Enums']["job_status"]
            }[]
                          SetofOptions: {
        from: "*"
        to: "processing_jobs"
        isOneToOne: false
        isSetofReturn: true
      } },
"claim_recording_cut_jobs":
{ Args: { "p_lease_minutes"?: number,"p_limit": number,"p_worker": string }; Returns: {
              "attempts": number,
"case_id": string,
"created_at": string,
"crop_id": string,
"due_at": string,
"erased_at": string | null,
"finished_at": string | null,
"id": string,
"last_error": string | null,
"locked_at": string | null,
"locked_by": string | null,
"max_attempts": number,
"operator_id": string,
"recording_id": string,
"run_after": string,
"started_at": string | null,
"status": string,
"task_id": string,
"updated_at": string
            }[]
                          SetofOptions: {
        from: "*"
        to: "recording_cut_jobs"
        isOneToOne: false
        isSetofReturn: true
      } },
"claim_report_send":
{ Args: { "p_id": string,"p_message_id": string,"p_test_recipient"?: string }; Returns: {
              "attachment_name": string,"body": string,"case_id": string,"case_ref": string,"cc_addresses": (string)[],"formats": (string)[],"id": string,"in_reply_to": string,"message_id": string,"references_ids": (string)[],"report_id": string,"subject": string,"to_addresses": (string)[]
            }[]
                           },
"close_case":
{ Args: { "p_case_id": string,"p_note"?: string }; Returns: undefined
                           },
"compiled_pdf_context":
{ Args: { "p_job_id": string }; Returns: Json
                           },
"complete_compiled_pdf_job":
{ Args: { "p_error"?: string,"p_final"?: boolean,"p_job_id": string,"p_skipped"?: Json,"p_status": Database["public"]['Enums']["job_status"],"p_worker": string }; Returns: undefined
                           },
"complete_email_analysis_job":
{ Args: { "p_error"?: string,"p_job_id": number,"p_status": Database["public"]['Enums']["job_status"],"p_worker": string }; Returns: undefined
                           },
"complete_fe_signed_copy_job":
{ Args: { "p_error"?: string,"p_final"?: boolean,"p_job_id": string,"p_status": string,"p_worker": string }; Returns: undefined
                           },
"complete_field_task":
{ Args: { "p_note"?: string,"p_task_id": string }; Returns: undefined
                           },
"complete_processing_job":
{ Args: { "p_error"?: string,"p_job_id": number,"p_status": Database["public"]['Enums']["job_status"] }; Returns: undefined
                           },
"complete_recording_cut_job":
{ Args: { "p_error"?: string,"p_final"?: boolean,"p_job_id": string,"p_status": string,"p_worker": string }; Returns: undefined
                           },
"complete_report_send":
{ Args: { "p_delivery": string,"p_id": string,"p_link_expires": string,"p_pack_path": string }; Returns: string
                           },
"confirm_fe_details":
{ Args: { "p_details": Json,"p_user_id": string }; Returns: string
                           },
"confirm_intake":
{ Args: { "p_extraction_id": string,"p_template_id": string,"p_values": Json }; Returns: string
                           },
"create_case_direct":
{ Args: { "p_note"?: string,"p_owner_id"?: string,"p_template_id": string,"p_values": Json }; Returns: {
              "case_id": string,"case_ref": string
            }[]
                           },
"create_fe_agreement":
{ Args: { "p_details_id": string,"p_page_code": string,"p_page_count": number,"p_r2_key": string,"p_sha256": string,"p_size_bytes": number,"p_template_key": string,"p_template_version": number,"p_user_id": string }; Returns: string
                           },
"create_field_task":
{ Args: { "p_assignee_id": string,"p_case_id": string,"p_checklist_template_id"?: string,"p_due_at"?: string,"p_instructions"?: string,"p_intention"?: string,"p_items"?: Json,"p_kind"?: Database["public"]['Enums']["task_kind"],"p_location_text"?: string,"p_parent_task_id"?: string,"p_reason"?: string,"p_title": string }; Returns: string
                           },
"create_report_version":
{ Args: { "p_case_id": string,"p_files": Json,"p_notes"?: string,"p_photos": Json,"p_report_id": string,"p_values_token": string }; Returns: Json
                           },
"delete_own_evidence":
{ Args: { "p_client_request_id": string,"p_evidence_id": string }; Returns: Json
                           },
"device_derivative_target":
{ Args: { "p_originals": (string)[],"p_task_id": string }; Returns: Json
                           },
"dismiss_mail_suggestion":
{ Args: { "p_suggestion_id": string }; Returns: undefined
                           },
"drain_authorize_upload":
{ Args: { "p_device_captured_at": string,"p_device_id": string,"p_secret": string,"p_sha256": string,"p_task_id": string }; Returns: string
                           },
"drain_check":
{ Args: { "p_action"?: string,"p_device_id": string,"p_secret": string }; Returns: {
              "result": string,"retry_after_seconds": number
            }[]
                           },
"drain_finish":
{ Args: { "p_device_id": string,"p_discarded_count"?: number,"p_secret": string }; Returns: undefined
                           },
"drain_post_message":
{ Args: { "p_body"?: string,"p_case_id": string,"p_client_message_id": string,"p_device_id": string,"p_items"?: Json,"p_kind": Database["public"]['Enums']["message_kind"],"p_reply_to"?: string,"p_secret": string,"p_task_id"?: string }; Returns: string
                           },
"drain_report_outbox":
{ Args: { "p_device_id": string,"p_oldest_pending_at"?: string,"p_pending_bytes": number,"p_pending_count": number,"p_secret": string }; Returns: undefined
                           },
"drain_status":
{ Args: { "p_device_id": string,"p_secret": string }; Returns: {
              "deactivated_at": string,"drain_until": string,"state": string
            }[]
                           },
"email_analysis_context":
{ Args: { "p_job_id": number }; Returns: Json
                           },
"enqueue_email_analysis":
{ Args: { "p_email_id": string }; Returns: number
                           },
"enqueue_reprocessing":
{ Args: { "p_evidence_ids": (string)[],"p_pipeline_version": string,"p_stages": (Database["public"]['Enums']["processing_stage"])[] }; Returns: number
                           },
"erase_recording_parts":
{ Args: { "p_job_id": string,"p_worker": string }; Returns: Json
                           },
"escalate_stuck_intake_retries":
{ Args: Record<PropertyKey, never>; Returns: {
              "email_id": string,"email_status": Database["public"]['Enums']["email_status"],"from_address": string,"received_at": string,"retry_attempts": number,"retry_requested_at": string,"subject": string
            }[]
                           },
"escalate_unattended_cases":
{ Args: Record<PropertyKey, never>; Returns: number
                           },
"evidence_purge_candidates":
{ Args: { "p_days"?: number }; Returns: {
              "archive_location": string,"archived_at": string,"case_id": string,"evidence_id": string,"last_submitted_at": string,"storage_backend": string,"storage_path": string
            }[]
                           },
"evidence_upload_target":
{ Args: { "p_sha256": (string)[],"p_task_id": string }; Returns: {
              "case_id": string,"stored_sha256": (string)[]
            }[]
                           },
"fail_report_send":
{ Args: { "p_ambiguous"?: boolean,"p_error": string,"p_id": string }; Returns: undefined
                           },
"fe_file_for_view":
{ Args: { "p_id": string,"p_kind": string }; Returns: {
              "file_name": string,"mime": string,"r2_key": string
            }[]
                           },
"fe_signed_copy_context":
{ Args: { "p_job_id": string }; Returns: Json
                           },
"fe_upload_allowed":
{ Args: { "p_mime": string,"p_r2_key": string,"p_size_bytes": number }; Returns: boolean
                           },
"field_case_list":
{ Args: Record<PropertyKey, never>; Returns: {
              "case_id": string,"case_ref": string,"claim_type": Database["public"]['Enums']["claim_type"],"insurer_name": string,"last_message_at": string,"last_message_preview": string,"list": string,"title": string,"unread_count": number
            }[]
                           },
"finish_fe_signed_copy":
{ Args: { "p_copy_id": string,"p_pdf_r2_key"?: string,"p_pdf_sha256"?: string,"p_pdf_size_bytes"?: number }; Returns: undefined
                           },
"intake_config":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"intake_confirmed_case_ref":
{ Args: { "p_extraction_id": string }; Returns: string
                           },
"intake_ingest":
{ Args: { "p": Json }; Returns: Json
                           },
"intake_record_failure":
{ Args: { "p_error": string,"p_from"?: string,"p_message_id": string,"p_raw_storage_path": string,"p_subject"?: string }; Returns: string
                           },
"intake_retry":
{ Args: { "p_email_id": string }; Returns: string
                           },
"intake_retry_failed":
{ Args: { "p_email_id": string,"p_error": string }; Returns: boolean
                           },
"is_admin":
{ Args: Record<PropertyKey, never>; Returns: boolean
                           },
"is_field":
{ Args: Record<PropertyKey, never>; Returns: boolean
                           },
"is_staff":
{ Args: Record<PropertyKey, never>; Returns: boolean
                           },
"link_mail_suggestions":
{ Args: { "p_links": Json,"p_task_id": string }; Returns: number
                           },
"load_assist_limits":
{ Args: { "p_config": Json }; Returns: Json
                           },
"load_case_template":
{ Args: { "p_activate"?: boolean,"p_config": Json,"p_source_file"?: string }; Returns: {
              "created": boolean,"template_id": string,"version": number
            }[]
                           },
"load_evidence_categories":
{ Args: { "p_categories": Json }; Returns: number
                           },
"load_fe_agreement_template":
{ Args: { "p_activate": boolean,"p_key": string,"p_layout": Json,"p_version": number }; Returns: string
                           },
"location_device_check":
{ Args: { "p_device_id": string,"p_secret": string }; Returns: {
              "profile_id": string,"result": string,"retry_after_seconds": number
            }[]
                           },
"location_trail":
{ Args: { "p_from": string,"p_profile_id": string,"p_to": string }; Returns: {
              "accuracy_m": number,"battery_pct": number,"end_note": string,"end_reason": string,"id": number,"kind": Database["public"]['Enums']["location_point_kind"],"lat": number,"lon": number,"mocked": boolean,"received_at": string,"received_late": boolean,"recorded_at": string
            }[]
                           },
"location_trail_people":
{ Args: Record<PropertyKey, never>; Returns: {
              "full_name": string,"last_kind": Database["public"]['Enums']["location_point_kind"],"last_point_at": string,"on_duty": boolean,"profile_id": string,"region": string
            }[]
                           },
"mail_analysis_pending":
{ Args: { "p_evidence_id": string }; Returns: boolean
                           },
"mark_fields_reviewed":
{ Args: { "p_case_id": string,"p_field_keys": (string)[] }; Returns: number
                           },
"mark_thread_read":
{ Args: { "p_case_id": string }; Returns: undefined
                           },
"my_task_upload_count":
{ Args: { "p_task_id": string }; Returns: number
                           },
"note_fe_payment":
{ Args: { "p_note": string,"p_payment_id": string }; Returns: undefined
                           },
"ocr_wanted":
{ Args: { "p_evidence_id": string }; Returns: boolean
                           },
"office_upload_target":
{ Args: { "p_case_id": string,"p_sha256": (string)[] }; Returns: Json
                           },
"post_office_files":
{ Args: { "p_case_id": string,"p_category_id"?: string,"p_client_message_id": string,"p_items": Json,"p_note"?: string,"p_visibility": string }; Returns: Json
                           },
"post_staff_note":
{ Args: { "p_body": string,"p_case_id": string,"p_client_message_id": string,"p_reply_to"?: string }; Returns: string
                           },
"post_thread_message":
{ Args: { "p_body"?: string,"p_case_id": string,"p_client_message_id": string,"p_items"?: Json,"p_kind": Database["public"]['Enums']["message_kind"],"p_reply_to"?: string,"p_task_id"?: string }; Returns: string
                           },
"prepare_report_preview":
{ Args: { "p_case_id": string }; Returns: Json
                           },
"prepare_report_version":
{ Args: { "p_case_id": string }; Returns: Json
                           },
"raise_sos":
{ Args: { "p_battery": number,"p_client_sos_id": string,"p_locations"?: Json,"p_raised_at": string,"p_source": string }; Returns: Json
                           },
"raise_sos_by_sms":
{ Args: { "p_battery": number,"p_body": string,"p_from": string,"p_is_sos": boolean,"p_location": Json,"p_provider": string,"p_provider_message_id": string,"p_received_at": string,"p_short_id": string }; Returns: Json
                           },
"raise_sos_for_device":
{ Args: { "p_battery": number,"p_client_sos_id": string,"p_device_id": string,"p_locations"?: Json,"p_profile_id": string,"p_raised_at": string,"p_source": string }; Returns: Json
                           },
"reassign_case":
{ Args: { "p_assignee_id": string,"p_case_id": string,"p_reason": string }; Returns: undefined
                           },
"reassign_field_task":
{ Args: { "p_assignee_id": string,"p_reason": string,"p_task_id": string }; Returns: undefined
                           },
"record_attachment_location":
{ Args: { "p_latitude": number,"p_longitude": number,"p_sha256": string,"p_taken_at"?: string }; Returns: boolean
                           },
"record_case_judgement":
{ Args: { "p_case_id": string,"p_notes": string,"p_outcome_key": string }; Returns: string
                           },
"record_compiled_pdf":
{ Args: { "p_job_id": string,"p_result": Json,"p_worker": string }; Returns: Json
                           },
"record_device_derivative":
{ Args: { "p_case_id": string,"p_original_sha256": string,"p_pixel_height": number,"p_pixel_width": number,"p_sha256": string,"p_size_bytes": number,"p_storage_path": string,"p_width": number }; Returns: Json
                           },
"record_device_ocr":
{ Args: { "p_blocks": Json,"p_case_id": string,"p_description": string,"p_engine_version": string,"p_lang": string,"p_mean_confidence": number,"p_original_sha256": string,"p_source_width": number,"p_text": string }; Returns: Json
                           },
"record_email_analysis":
{ Args: { "p_job_id": number,"p_result": Json,"p_worker": string }; Returns: Json
                           },
"record_fe_id_ocr":
{ Args: { "p_blocks": Json,"p_photo_id": string,"p_source_width": number,"p_text": string }; Returns: undefined
                           },
"record_fe_id_photo":
{ Args: { "p_client_photo_id": string,"p_consent": boolean,"p_kind": string,"p_mime": string,"p_r2_key": string,"p_sha256": string,"p_size_bytes": number }; Returns: string
                           },
"record_fe_payment":
{ Args: { "p_amount_paise": number,"p_case_id": string,"p_client_request_id": string,"p_fe_user_id": string,"p_method": Database["public"]['Enums']["fe_payment_method"],"p_note": string,"p_paid_on": string,"p_proof_path": string,"p_transaction_ref": string }; Returns: string
                           },
"record_fe_signed_copy_pdf":
{ Args: { "p_job_id": string,"p_r2_key": string,"p_sha256": string,"p_size_bytes": number,"p_worker": string }; Returns: undefined
                           },
"record_fe_signed_page":
{ Args: { "p_code_read": string,"p_copy_id": string,"p_mime": string,"p_page_no": number,"p_r2_key": string,"p_sha256": string,"p_size_bytes": number }; Returns: string
                           },
"record_field_suggestions":
{ Args: { "p_evidence_id": string,"p_rows": Json }; Returns: number
                           },
"record_insurer_receipt":
{ Args: { "p_allocations"?: Json,"p_amount_paise": number,"p_client_request_id": string,"p_insurer_id": string,"p_method": Database["public"]['Enums']["fe_payment_method"],"p_note": string,"p_proof_path": string,"p_received_on": string,"p_tds_paise": number,"p_transaction_ref": string }; Returns: string
                           },
"record_llm_labels":
{ Args: { "p_evidence_id": string,"p_result": Json,"p_superseded"?: Json }; Returns: Json
                           },
"record_location_points":
{ Args: { "p_device_id": string,"p_points": Json,"p_profile_id": string }; Returns: Json
                           },
"record_manual_submission":
{ Args: { "p_case_id": string,"p_channel": Database["public"]['Enums']["submission_channel"],"p_formats": (string)[],"p_insurer_reference": string,"p_note": string,"p_report_id"?: string,"p_submitted_at"?: string }; Returns: string
                           },
"record_office_signed_copy":
{ Args: { "p_agreement_id": string,"p_client_copy_id": string,"p_r2_key": string,"p_sha256": string,"p_size_bytes": number }; Returns: string
                           },
"record_recording_cut_file":
{ Args: { "p_crop_no": number,"p_job_id": string,"p_result": Json,"p_worker": string }; Returns: Json
                           },
"record_recording_cut_frame":
{ Args: { "p_crop_no": number,"p_job_id": string,"p_source_evidence_id": string,"p_storage_path"?: string,"p_worker": string }; Returns: Json
                           },
"record_submission_ack":
{ Args: { "p_ack_at": string,"p_insurer_reference"?: string,"p_note": string,"p_submission_id": string }; Returns: undefined
                           },
"recording_cut_context":
{ Args: { "p_job_id": string }; Returns: Json
                           },
"register_alert_device":
{ Args: { "p_app_version"?: string,"p_fcm_token": string }; Returns: Json
                           },
"register_field_device":
{ Args: { "p_device_id": string,"p_platform"?: string,"p_secret_sha256": string }; Returns: undefined
                           },
"reject_intake":
{ Args: { "p_extraction_id": string,"p_reason": string }; Returns: undefined
                           },
"release_compiled_pdf_job":
{ Args: { "p_job_id": string,"p_worker": string }; Returns: undefined
                           },
"release_email_analysis_job":
{ Args: { "p_job_id": number,"p_worker": string }; Returns: undefined
                           },
"release_fe_agreement":
{ Args: { "p_agreement_id": string }; Returns: undefined
                           },
"release_fe_signed_copy_job":
{ Args: { "p_job_id": string,"p_worker": string }; Returns: undefined
                           },
"release_processing_job":
{ Args: { "p_job_id": number,"p_reason"?: string }; Returns: string
                           },
"release_recording_cut_job":
{ Args: { "p_job_id": string,"p_worker": string }; Returns: undefined
                           },
"remove_field_checklist_item":
{ Args: { "p_item_id": string }; Returns: undefined
                           },
"remove_task_checklist_item":
{ Args: { "p_item_id": string }; Returns: undefined
                           },
"reopen_case":
{ Args: { "p_case_id": string,"p_reason": string }; Returns: undefined
                           },
"report_assist_begin":
{ Args: { "p_action": string,"p_case_id": string,"p_field_key"?: string,"p_judgement_id"?: string }; Returns: Json
                           },
"report_assist_finish":
{ Args: { "p_assist_id": string,"p_result": Json }; Returns: undefined
                           },
"report_draft_mark_running":
{ Args: { "p_draft_id": string }; Returns: undefined
                           },
"report_outbox_status":
{ Args: { "p_device_id": string,"p_oldest_pending_at"?: string,"p_pending_bytes": number,"p_pending_count": number }; Returns: undefined
                           },
"report_send_target":
{ Args: { "p_case_id": string }; Returns: {
              "cc_addresses": (string)[],"email_id": string,"gmail_thread_id": string,"in_reply_to": string,"original_subject": string,"references_ids": (string)[],"to_addresses": (string)[]
            }[]
                           },
"request_compiled_pdf":
{ Args: { "p_checklist_item_id"?: string,"p_client_request_id"?: string,"p_evidence_ids": (string)[],"p_task_id": string,"p_title": string }; Returns: string
                           },
"request_intake_retry":
{ Args: { "p_email_id": string }; Returns: string
                           },
"request_portal_pack":
{ Args: { "p_case_id": string,"p_formats": (string)[] }; Returns: string
                           },
"request_report_send":
{ Args: { "p_attachment_name": string,"p_body": string,"p_case_id": string,"p_cc": (string)[],"p_formats": (string)[],"p_subject": string,"p_to": (string)[] }; Returns: string
                           },
"resolve_fe_payment":
{ Args: { "p_action": string,"p_note"?: string,"p_payment_id": string }; Returns: Database["public"]['Enums']["fe_payment_status"]
                           },
"resolve_report_send":
{ Args: { "p_id": string,"p_sent_at"?: string,"p_was_sent": boolean }; Returns: undefined
                           },
"respond_fe_payment":
{ Args: { "p_note"?: string,"p_payment_id": string,"p_response": string }; Returns: Database["public"]['Enums']["fe_payment_status"]
                           },
"restore_evidence":
{ Args: { "p_evidence_id": string,"p_reason"?: string }; Returns: undefined
                           },
"retry_auto_assign":
{ Args: { "p_case_id": string }; Returns: string
                           },
"retry_compiled_pdf":
{ Args: { "p_job_id": string }; Returns: undefined
                           },
"retry_recording_cut_job":
{ Args: { "p_job_id": string }; Returns: undefined
                           },
"retry_report_send":
{ Args: { "p_id": string }; Returns: undefined
                           },
"review_fe_id_photo":
{ Args: { "p_decision": string,"p_photo_id": string,"p_reason": string }; Returns: undefined
                           },
"review_fe_signed_copy":
{ Args: { "p_copy_id": string,"p_decision": string,"p_reason": string }; Returns: undefined
                           },
"save_case_field_values":
{ Args: { "p_case_id": string,"p_expected": Json,"p_values": Json }; Returns: Json
                           } |
{ Args: { "p_assist": Json,"p_case_id": string,"p_expected": Json,"p_values": Json }; Returns: Json
                           },
"save_checklist_template":
{ Args: { "p_claim_type": Database["public"]['Enums']["claim_type"],"p_default_intention"?: string,"p_expected_version": number,"p_insurer_id": string,"p_items": Json,"p_name": string,"p_template_id": string }; Returns: {
              "id": string,"version": number
            }[]
                           },
"set_availability":
{ Args: { "p_availability": Database["public"]['Enums']["staff_availability"],"p_until"?: string,"p_user_id": string }; Returns: undefined
                           },
"set_case_bill":
{ Args: { "p_amount_paise": number,"p_case_id": string,"p_invoice_date"?: string,"p_invoice_no"?: string,"p_note"?: string }; Returns: string
                           },
"set_evidence_labels":
{ Args: { "p_category_ids": (string)[],"p_evidence_id": string }; Returns: undefined
                           },
"set_fe_fee":
{ Args: { "p_amount_paise": number,"p_case_id": string,"p_fe_user_id": string,"p_note"?: string }; Returns: string
                           },
"set_recording_crops":
{ Args: { "p_client_crop_id": string,"p_crops": Json,"p_recording_id": string }; Returns: Json
                           },
"set_report_photo_choices":
{ Args: { "p_case_id": string,"p_draft_id"?: string,"p_photos": Json,"p_section_key": string }; Returns: number
                           },
"set_sos_sms_numbers":
{ Args: { "p_numbers": Json }; Returns: {
              "e164": string,"label": string,"slot": number
            }[]
                           },
"set_task_intention":
{ Args: { "p_intention": string,"p_task_id": string }; Returns: boolean
                           },
"share_task_files":
{ Args: { "p_evidence_ids": (string)[],"p_task_id": string }; Returns: number
                           },
"skip_pending_email_analysis":
{ Args: { "p_reason"?: string }; Returns: number
                           },
"sos_dispatch_done":
{ Args: { "p_ring_ids": (string)[],"p_stop_ids": (string)[],"p_unregistered_device_ids": (string)[] }; Returns: undefined
                           },
"sos_dispatch_plan":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"sos_history":
{ Args: { "p_before"?: string,"p_limit"?: number }; Returns: {
              "ack_note": string,"acknowledged_at": string,"acknowledged_by": string,"acknowledged_by_name": string,"battery_pct": number,"dispatch_count": number,"fe_name": string,"fe_phone": string,"locations": Json,"profile_id": string,"raised_at": string,"received_at": string,"sos_id": string,"source": string
            }[]
                           },
"sos_sms_numbers":
{ Args: Record<PropertyKey, never>; Returns: {
              "e164": string,"label": string,"slot": number
            }[]
                           },
"sos_sms_senders":
{ Args: Record<PropertyKey, never>; Returns: {
              "e164": string,"fe_name": string,"profile_id": string
            }[]
                           },
"staff_workload":
{ Args: Record<PropertyKey, never>; Returns: {
              "open_cases": number,"open_tasks": number,"profile_id": string
            }[]
                           },
"start_fe_signed_copy":
{ Args: { "p_agreement_id": string,"p_client_copy_id": string,"p_source": string }; Returns: string
                           },
"unregister_alert_device":
{ Args: { "p_device_id": string }; Returns: boolean
                           },
"unshare_task_files":
{ Args: { "p_evidence_ids": (string)[],"p_task_id": string }; Returns: number
                           },
"update_field_task":
{ Args: { "p_due_at"?: string,"p_instructions"?: string,"p_location_text"?: string,"p_task_id": string,"p_title": string }; Returns: boolean
                           },
"update_task_checklist_item":
{ Args: { "p_category_id": string,"p_description": string,"p_is_mandatory": boolean,"p_item_id": string }; Returns: undefined
                           },
"void_fe_payment":
{ Args: { "p_payment_id": string,"p_reason": string }; Returns: undefined
                           },
"void_insurer_receipt":
{ Args: { "p_reason": string,"p_receipt_id": string }; Returns: undefined
                           },
"withdraw_fe_agreement":
{ Args: { "p_agreement_id": string,"p_reason": string }; Returns: undefined
                           },
"withdraw_message":
{ Args: { "p_message_id": string }; Returns: undefined
                           }
          }
          Enums: {
            "approval_decision": "pending"|"approved"|"changes_requested","assignment_strategy": "least_loaded"|"round_robin","capture_source": "camera"|"gallery"|"share"|"web_upload"|"email_attachment"|"compiled_pdf"|"recording_cut","case_status": "received"|"intake_confirmed"|"assigned"|"field_in_progress"|"office_review"|"orchestrator_review"|"submitted"|"closed"|"cancelled","checklist_status": "pending"|"captured"|"not_available"|"waived","claim_type": "health"|"motor"|"death"|"personal_accident"|"property"|"other","email_classification": "unclassified"|"new_case"|"reminder"|"additional_docs"|"query"|"other","email_status": "pending"|"processing"|"processed"|"failed"|"retry_requested"|"ignored","entity_type": "hospital"|"garage"|"doctor"|"agent"|"police_station"|"other","evidence_relevance": "unreviewed"|"relevant"|"not_relevant","evidence_type": "photo"|"document"|"audio"|"video"|"note","extraction_status": "pending_review"|"confirmed"|"rejected","fe_payment_event_kind": "recorded"|"received"|"not_received"|"wrong_amount"|"reopened"|"voided"|"office_note","fe_payment_method": "upi"|"neft"|"imps"|"rtgs"|"bank_transfer"|"cheque"|"cash"|"other","fe_payment_status": "awaiting_fe"|"confirmed"|"disputed"|"void","field_value_source": "email_parser"|"llm"|"office"|"suggestion","job_status": "queued"|"running"|"done"|"failed"|"skipped","label_source": "operator"|"filename_rule"|"text_rule"|"model"|"llm"|"human","location_point_kind": "duty_start"|"duty_end"|"duty_resumed"|"fix"|"no_fix"|"location_off"|"location_on"|"permission_off","message_kind": "text"|"media"|"voice"|"system"|"request","party_role": "insured"|"patient"|"claimant"|"nominee"|"driver"|"witness"|"other","processing_stage": "text_extract"|"ocr"|"label"|"field_suggest","report_status": "draft"|"final","staff_availability": "available"|"on_leave"|"unavailable","submission_channel": "email"|"portal"|"other","suggestion_status": "pending"|"accepted"|"rejected","task_kind": "initial"|"re_investigation"|"office"|"other","task_status": "pending"|"in_progress"|"completed"|"cancelled","template_field_source": "intake"|"office","template_field_type": "text"|"long_text"|"number"|"currency"|"date"|"datetime"|"choice"|"multi_choice"|"boolean","user_role": "admin"|"orchestrator"|"office"|"field"
          }
          CompositeTypes: {
            [_ in never]: never
          }
        }
}

type DatabaseWithoutInternals = Omit<Database, '__InternalSupabase'>

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
  ? (DefaultSchema["Tables"] & DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
      Row: infer R
    }
    ? R
    : never
  : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
  ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
      Insert: infer I
    }
    ? I
    : never
  : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
  ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
      Update: infer U
    }
    ? U
    : never
  : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never
> = DefaultSchemaEnumNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
  ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
  : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never
> = PublicCompositeTypeNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
  ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
  : never

export const Constants = {
  "graphql_public": {
          Enums: {
            
          }
        },"public": {
          Enums: {
            "approval_decision": ["pending", "approved", "changes_requested"],"assignment_strategy": ["least_loaded", "round_robin"],"capture_source": ["camera", "gallery", "share", "web_upload", "email_attachment", "compiled_pdf", "recording_cut"],"case_status": ["received", "intake_confirmed", "assigned", "field_in_progress", "office_review", "orchestrator_review", "submitted", "closed", "cancelled"],"checklist_status": ["pending", "captured", "not_available", "waived"],"claim_type": ["health", "motor", "death", "personal_accident", "property", "other"],"email_classification": ["unclassified", "new_case", "reminder", "additional_docs", "query", "other"],"email_status": ["pending", "processing", "processed", "failed", "retry_requested", "ignored"],"entity_type": ["hospital", "garage", "doctor", "agent", "police_station", "other"],"evidence_relevance": ["unreviewed", "relevant", "not_relevant"],"evidence_type": ["photo", "document", "audio", "video", "note"],"extraction_status": ["pending_review", "confirmed", "rejected"],"fe_payment_event_kind": ["recorded", "received", "not_received", "wrong_amount", "reopened", "voided", "office_note"],"fe_payment_method": ["upi", "neft", "imps", "rtgs", "bank_transfer", "cheque", "cash", "other"],"fe_payment_status": ["awaiting_fe", "confirmed", "disputed", "void"],"field_value_source": ["email_parser", "llm", "office", "suggestion"],"job_status": ["queued", "running", "done", "failed", "skipped"],"label_source": ["operator", "filename_rule", "text_rule", "model", "llm", "human"],"location_point_kind": ["duty_start", "duty_end", "duty_resumed", "fix", "no_fix", "location_off", "location_on", "permission_off"],"message_kind": ["text", "media", "voice", "system", "request"],"party_role": ["insured", "patient", "claimant", "nominee", "driver", "witness", "other"],"processing_stage": ["text_extract", "ocr", "label", "field_suggest"],"report_status": ["draft", "final"],"staff_availability": ["available", "on_leave", "unavailable"],"submission_channel": ["email", "portal", "other"],"suggestion_status": ["pending", "accepted", "rejected"],"task_kind": ["initial", "re_investigation", "office", "other"],"task_status": ["pending", "in_progress", "completed", "cancelled"],"template_field_source": ["intake", "office"],"template_field_type": ["text", "long_text", "number", "currency", "date", "datetime", "choice", "multi_choice", "boolean"],"user_role": ["admin", "orchestrator", "office", "field"]
          }
        }
} as const
