"use client";

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CityCombobox } from "@/components/cities/CityCombobox";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Loader2 } from "lucide-react";
import { useUrlParams } from "@/hooks/useUrlParams";
import { MeetingTaskType, TASK_CONFIG } from "@/lib/tasks/types";

const ALL_TASK_TYPES = Object.keys(TASK_CONFIG) as MeetingTaskType[];

interface TaskFiltersProps {
  dateFrom: string | undefined;
  dateTo: string | undefined;
  cityId: string | undefined;
  taskTypes: MeetingTaskType[];
  versionMin: string | undefined;
  versionMax: string | undefined;
  maxVersion: number;
  availableCities: { id: string; name: string; name_en: string }[];
}

export function TaskFilters({
  dateFrom,
  dateTo,
  cityId,
  taskTypes,
  versionMin,
  versionMax,
  maxVersion,
  availableCities,
}: TaskFiltersProps) {
  const { updateParam, isPending } = useUrlParams();

  const handleTaskTypesChange = (value: string) => {
    updateParam("taskTypes", value === "default" ? null : value);
  };

  const taskTypesValue = taskTypes.join(",");

  const taskTypeOptions = [
    { value: "default", label: "Core (transcribe, agenda, summarize)" },
    { value: "transcribe", label: "Transcribe only" },
    { value: "processAgenda", label: "Process Agenda only" },
    { value: "summarize", label: "Summarize only" },
    { value: ALL_TASK_TYPES.join(","), label: "All task types" },
  ];

  const matchingOption = taskTypeOptions.find(
    o => o.value === taskTypesValue || (o.value === "default" && taskTypesValue === "transcribe,processAgenda,summarize")
  );
  const selectTaskTypesValue = matchingOption ? matchingOption.value : taskTypesValue;

  // Build version options: "Any", 0 (unversioned), 1, 2, ... maxVersion
  const versionOptions = [
    { value: "any", label: "Any" },
    { value: "0", label: "Unversioned" },
    ...Array.from({ length: maxVersion }, (_, i) => ({
      value: String(i + 1),
      label: `v${i + 1}`,
    })),
  ];

  return (
    <>
      <div className="w-full md:w-40">
        <Label htmlFor="dateFrom-filter" className="mb-1.5 block text-[13px] text-muted-foreground">
          From
        </Label>
        <Input
          id="dateFrom-filter"
          type="date"
          defaultValue={dateFrom ?? ""}
          disabled={isPending}
          onChange={(e) => {
            // "all" signals no lower bound (overrides the Jan 1 default)
            updateParam("dateFrom", e.target.value || "all");
          }}
        />
      </div>

      <div className="w-full md:w-40">
        <Label htmlFor="dateTo-filter" className="mb-1.5 block text-[13px] text-muted-foreground">
          To
        </Label>
        <Input
          id="dateTo-filter"
          type="date"
          defaultValue={dateTo ?? ""}
          disabled={isPending}
          onChange={(e) => {
            updateParam("dateTo", e.target.value || null);
          }}
        />
      </div>

      <div className="w-full md:w-52">
        <Label htmlFor="city-filter" className="mb-1.5 block text-[13px] text-muted-foreground">
          City
        </Label>
        <CityCombobox
          id="city-filter"
          cities={availableCities}
          value={cityId ?? null}
          onChange={(value) => updateParam("cityId", value)}
          getLabel={city => city.name_en}
          nullOption="All cities"
          disabled={isPending}
        />
      </div>

      <div className="w-full md:w-72">
        <Label htmlFor="taskTypes-filter" className="mb-1.5 block text-[13px] text-muted-foreground">
          Task types
        </Label>
        <Select value={selectTaskTypesValue} onValueChange={handleTaskTypesChange} disabled={isPending}>
          <SelectTrigger id="taskTypes-filter" disabled={isPending}>
            <SelectValue placeholder="Select task types" />
          </SelectTrigger>
          <SelectContent>
            {taskTypeOptions.map(option => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="w-full md:w-28">
        <Label htmlFor="versionMin-filter" className="mb-1.5 block text-[13px] text-muted-foreground">
          Version min
        </Label>
        <Select
          value={versionMin ?? "any"}
          onValueChange={(v) => updateParam("versionMin", v === "any" ? null : v)}
          disabled={isPending}
        >
          <SelectTrigger id="versionMin-filter" disabled={isPending}>
            <SelectValue placeholder="Any" />
          </SelectTrigger>
          <SelectContent>
            {versionOptions.map(option => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="w-full md:w-28">
        <Label htmlFor="versionMax-filter" className="mb-1.5 block text-[13px] text-muted-foreground">
          Version max
        </Label>
        <Select
          value={versionMax ?? "any"}
          onValueChange={(v) => updateParam("versionMax", v === "any" ? null : v)}
          disabled={isPending}
        >
          <SelectTrigger id="versionMax-filter" disabled={isPending}>
            <SelectValue placeholder="Any" />
          </SelectTrigger>
          <SelectContent>
            {versionOptions.map(option => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {isPending && (
        <div className="flex items-end pb-2">
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>Loading...</span>
          </div>
        </div>
      )}
    </>
  );
}
