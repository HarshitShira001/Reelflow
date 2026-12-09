"use client";

import Link from "next/link";
import AppNav from "@/components/AppNav";

export default function ProjectUnavailableScreen({ projectId = "404" }: { projectId?: string }) {
  return (
    <div className="min-h-screen bg-[#151A17] text-[#F2F0E8] flex flex-col antialiased selection:bg-[#91B89A] selection:text-[#151A17]">
      <AppNav showBackToVideos />

      {/* Main Content Area */}
      <main className="flex-1 flex items-center justify-center p-6 md:p-12">
        <div className="max-w-md w-full bg-[#1E2621] border border-[#27332C] rounded-2xl p-8 md:p-10 shadow-2xl text-center space-y-6">
          {/* Visual Icon Badge */}
          <div className="w-16 h-16 rounded-2xl bg-[#181F1A] border border-[#27332C] flex items-center justify-center text-[#91B89A] mx-auto shadow-inner">
            <span className="material-symbols-outlined text-3xl">visibility_off</span>
          </div>

          {/* Heading & Explanation */}
          <div className="space-y-2">
            <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-mono tracking-wider uppercase bg-[#181F1A] border border-[#27332C] text-[#A6ADA4]">
              Resource Inaccessible
            </div>
            <h1 className="text-xl md:text-2xl font-semibold text-[#F2F0E8] tracking-tight">
              We couldn&apos;t open this project.
            </h1>
            <p className="text-xs md:text-sm text-[#A6ADA4] leading-relaxed">
              This project may have been deleted, moved, or you might not have permission to view it in this workspace.
            </p>
          </div>

          {/* Metadata pill if ID provided */}
          {projectId && projectId !== "404" && (
            <div className="p-2.5 rounded-lg bg-[#151A17] border border-[#27332C] text-[11px] font-mono text-[#6D756C] truncate">
              Target ID: <span className="text-[#A6ADA4]">{projectId}</span>
            </div>
          )}

          {/* Action CTAs */}
          <div className="space-y-2.5 pt-2">
            <Link
              href="/dashboard"
              className="w-full py-3 px-4 rounded-xl bg-[#91B89A] hover:bg-[#A3CAA9] text-[#151A17] font-semibold text-xs transition-colors flex items-center justify-center gap-2 shadow-lg"
            >
              <span className="material-symbols-outlined text-[16px]">grid_view</span>
              Back to My Videos
            </Link>

            <Link
              href="/create"
              className="w-full py-2.5 px-4 rounded-xl bg-[#181F1A] hover:bg-[#242F29] text-[#A6ADA4] hover:text-[#F2F0E8] border border-[#27332C] text-xs font-medium transition-colors flex items-center justify-center gap-2"
            >
              <span className="material-symbols-outlined text-[16px]">add</span>
              Create a new video
            </Link>
          </div>

          <p className="text-[11px] text-[#6D756C] pt-2">
            Workspace RF-PROD · Private &amp; Secure Access
          </p>
        </div>
      </main>
    </div>
  );
}
