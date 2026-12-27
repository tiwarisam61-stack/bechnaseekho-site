export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.5"
  }
  public: {
    Tables: {
      careersync_resume_access: {
        Row: { application_id: string; approved: boolean; reviewed_by: string; reviewed_at: string }
        Insert: { application_id: string; approved: boolean; reviewed_by: string; reviewed_at?: string }
        Update: { approved?: boolean; reviewed_by?: string; reviewed_at?: string }
        Relationships: []
      }
      applications: {
        Row: {
          cover_letter: string | null
          created_at: string
          email: string
          full_name: string
          id: string
          job_id: string
          phone: string | null
          resume_path: string | null
          resume_url: string | null
          status: string
          updated_at: string
          user_id: string
        }
        Insert: {
          cover_letter?: string | null
          created_at?: string
          email: string
          full_name: string
          id?: string
          job_id: string
          phone?: string | null
          resume_path?: string | null
          resume_url?: string | null
          status?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          cover_letter?: string | null
          created_at?: string
          email?: string
          full_name?: string
          id?: string
          job_id?: string
          phone?: string | null
          resume_path?: string | null
          resume_url?: string | null
          status?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "applications_job_id_fkey"
            columns: ["job_id"]
            isOneToOne: false
            referencedRelation: "jobs"
            referencedColumns: ["id"]
          },
        ]
      }
      blog_comments: {
        Row: {
          author_name: string | null
          blog_slug: string
          content: string
          created_at: string
          id: string
          updated_at: string
          user_id: string
        }
        Insert: {
          author_name?: string | null
          blog_slug: string
          content: string
          created_at?: string
          id?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          author_name?: string | null
          blog_slug?: string
          content?: string
          created_at?: string
          id?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      blog_ratings: {
        Row: {
          blog_slug: string
          created_at: string
          id: string
          rating: number
          updated_at: string
          user_id: string
        }
        Insert: {
          blog_slug: string
          created_at?: string
          id?: string
          rating: number
          updated_at?: string
          user_id: string
        }
        Update: {
          blog_slug?: string
          created_at?: string
          id?: string
          rating?: number
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      error_reports: {
        Row: {
          created_at: string
          extra: Json | null
          id: string
          message: string
          route: string | null
          screenshot_url: string | null
          stack: string | null
          user_agent: string | null
          user_id: string | null
          viewport: string | null
        }
        Insert: {
          created_at?: string
          extra?: Json | null
          id?: string
          message: string
          route?: string | null
          screenshot_url?: string | null
          stack?: string | null
          user_agent?: string | null
          user_id?: string | null
          viewport?: string | null
        }
        Update: {
          created_at?: string
          extra?: Json | null
          id?: string
          message?: string
          route?: string | null
          screenshot_url?: string | null
          stack?: string | null
          user_agent?: string | null
          user_id?: string | null
          viewport?: string | null
        }
        Relationships: []
      }
      jobs: {
        Row: {
          application_deadline: string | null
          benefits: string[]
          company: string
          company_overview: string | null
          company_website: string | null
          created_at: string
          description: string
          employment_type: string
          experience: string
          external_id: string | null
          id: string
          industry: string | null
          is_active: boolean
          is_verified: boolean
          location: string
          logo: string | null
          office_address: string | null
          open_positions: number | null
          posted_by: string | null
          preferred_skills: string[]
          recruiter_email: string | null
          recruiter_notes: string | null
          recruiter_whatsapp: string | null
          required_skills: string[]
          responsibilities: string[]
          role: string
          salary: string
          shift: string | null
          status: string
          tags: string[]
          updated_at: string
        }
        Insert: {
          application_deadline?: string | null
          benefits?: string[]
          company: string
          company_overview?: string | null
          company_website?: string | null
          created_at?: string
          description?: string
          employment_type?: string
          experience: string
          external_id?: string | null
          id?: string
          industry?: string | null
          is_active?: boolean
          is_verified?: boolean
          location: string
          logo?: string | null
          office_address?: string | null
          open_positions?: number | null
          posted_by?: string | null
          preferred_skills?: string[]
          recruiter_email?: string | null
          recruiter_notes?: string | null
          recruiter_whatsapp?: string | null
          required_skills?: string[]
          responsibilities?: string[]
          role: string
          salary: string
          shift?: string | null
          status?: string
          tags?: string[]
          updated_at?: string
        }
        Update: {
          application_deadline?: string | null
          benefits?: string[]
          company?: string
          company_overview?: string | null
          company_website?: string | null
          created_at?: string
          description?: string
          employment_type?: string
          experience?: string
          external_id?: string | null
          id?: string
          industry?: string | null
          is_active?: boolean
          is_verified?: boolean
          location?: string
          logo?: string | null
          office_address?: string | null
          open_positions?: number | null
          posted_by?: string | null
          preferred_skills?: string[]
          recruiter_email?: string | null
          recruiter_notes?: string | null
          recruiter_whatsapp?: string | null
          required_skills?: string[]
          responsibilities?: string[]
          role?: string
          salary?: string
          shift?: string | null
          status?: string
          tags?: string[]
          updated_at?: string
        }
        Relationships: []
      }
      profiles: {
        Row: {
          avatar_url: string | null
          company_name: string | null
          created_at: string
          full_name: string | null
          id: string
          phone: string | null
          updated_at: string
        }
        Insert: {
          avatar_url?: string | null
          company_name?: string | null
          created_at?: string
          full_name?: string | null
          id: string
          phone?: string | null
          updated_at?: string
        }
        Update: {
          avatar_url?: string | null
          company_name?: string | null
          created_at?: string
          full_name?: string | null
          id?: string
          phone?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      user_roles: {
        Row: {
          created_at: string
          id: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          role?: Database["public"]["Enums"]["app_role"]
          user_id?: string
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      careersync_review_resume: {
        Args: { actor_uid: string; target_application: string; next_approval: boolean; review_note: string }
        Returns: Database["public"]["Tables"]["applications"]["Row"][]
      }
      careersync_recruiter_resume: {
        Args: { actor_uid: string; target_candidate: string; upload_path: string | null; resume_bucket: string }
        Returns: Json
      }
      careersync_crm_resumes: {
        Args: { actor_uid: string; target_candidate: string }
        Returns: { object_path: string; created_at: string }[]
      }
      careersync_web_intake: {
        Args: { event_kind: string; event_id: string; firebase_uid: string | null; profile: Json; resume_path?: string | null }
        Returns: string | null
      }
      careersync_crm: {
        Args: { actor_uid: string; operation: string; input?: Json }
        Returns: Json
      }
      careersync_whatsapp: {
        Args: { action: string; input: Json }
        Returns: Json
      }
      careersync_portal_lookup_contacts: {
        Args: { actor_uid: string; candidate_id: string }
        Returns: Json
      }
      careersync_portal_self: {
        Args: { actor_uid: string; operation: string; input: Json }
        Returns: Json
      }
      careersync_approve_dialer_sign_in: {
        Args: { actor_uid: string; transfer_code: string; encrypted_session: string }
        Returns: boolean
      }
      careersync_claim_dialer_sign_in: {
        Args: { transfer_code: string }
        Returns: string | null
      }
      careersync_actor: {
        Args: { firebase_uid: string }
        Returns: { profile_id: string; actor_role: string }[]
      }
      is_free_email_provider: { Args: { _email: string }; Returns: boolean }
    }
    Enums: {
      app_role: "candidate" | "company" | "employee" | "admin"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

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
  : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
    DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
  ? R
  : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
    DefaultSchema["Views"])
  ? (DefaultSchema["Tables"] &
    DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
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
  : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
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
  : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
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
  : never = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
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
  : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
  ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
  : never

export const Constants = {
  public: {
    Enums: {
      app_role: ["candidate", "company", "employee", "admin"],
    },
  },
} as const
