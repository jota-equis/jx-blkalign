import type { GoogleTaskItem, NvmeChecklistDraftItem } from '../../lib/googleTasksClient';

export type WorkspaceHubTab = 'docs' | 'sheets' | 'tasks';

export type PendingWorkspaceAction =
  | {
      type: 'create-doc';
      title: string;
      partitionCount: number;
      benchmarkCount: number;
    }
  | {
      type: 'create-sheet';
      title: string;
      partitionCount: number;
      benchmarkCount: number;
    }
  | {
      type: 'append-sheet';
      spreadsheetId: string;
      spreadsheetTitle: string;
      spreadsheetUrl: string;
      sheetTitle: string;
    }
  | {
      type: 'publish-checklist';
      createNewList: boolean;
      targetListId: string;
      targetListTitle: string;
      dueDate: string;
      items: NvmeChecklistDraftItem[];
    }
  | {
      type: 'create-tasklist';
      title: string;
    }
  | {
      type: 'create-task';
      taskListId: string;
      taskListTitle: string;
      title: string;
      notes: string;
      dueDate: string;
    }
  | {
      type: 'toggle-task';
      taskListId: string;
      taskListTitle: string;
      task: GoogleTaskItem;
      nextCompleted: boolean;
    }
  | {
      type: 'delete-task';
      taskListId: string;
      taskListTitle: string;
      task: GoogleTaskItem;
    };
