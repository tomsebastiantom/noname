import { Alert, AlertDescription } from "../../../components/ui/alert";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../../../components/ui/card";
import { DataTable } from "../shared/DataTable";

export function ContentEntryTypeList({
  labels,
  types,
  error,
}: {
  labels: {
    title: string;
    description: string | null;
    contentTypesEmptyMessage: string;
    contentTypesTypeColumnHeader: string;
    contentTypesFieldsColumnHeader: string;
  };
  types: { name: string; fieldCount: number }[];
  error?: string | null;
}) {
  return (
    <Card className="max-w-2xl">
      <CardHeader>
        <CardTitle>{labels.title}</CardTitle>
        {labels.description && <CardDescription>{labels.description}</CardDescription>}
      </CardHeader>
      <CardContent className="space-y-4">
        {error ? (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        <DataTable
          rows={types}
          rowKey={(t) => t.name}
          onRowClick={(t) => {
            window.location.href = `/admin/content/${t.name}`;
          }}
          emptyMessage={labels.contentTypesEmptyMessage}
          columns={[
            {
              key: "name",
              header: labels.contentTypesTypeColumnHeader,
              cell: (t) => <span className="font-medium">{t.name}</span>,
            },
            {
              key: "fields",
              header: labels.contentTypesFieldsColumnHeader,
              cell: (t) => <span className="text-muted-foreground">{t.fieldCount}</span>,
            },
          ]}
        />
      </CardContent>
    </Card>
  );
}
